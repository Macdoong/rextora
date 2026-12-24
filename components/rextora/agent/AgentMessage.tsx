"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  BrainCircuit,
  AlertCircle,
  ShieldAlert,
  ChevronDown,
  RotateCcw,
  Database,
  Code2,
  FileSearch,
} from "lucide-react";
import type { AgentResponse } from "@/src/lib/rextora/agent/types";
import type { AgentResearchReportCustomerView } from "@/src/lib/rextora/agent/v2/research/researchReport";
import { LIFECYCLE_LABEL_KO } from "@/src/lib/rextora/agent/lifecycleStage";
import {
  sanitizePrimaryUserParagraphs,
  sanitizePrimaryUserText,
} from "@/src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";
import { ActionCard } from "./ActionCard";
import { ResearchCandidateReviewAction, ResearchCandidateReviewProvider } from "./ResearchCandidateReviewAction";
import { providerTokenTotalPresentation } from "../providerUsagePresentation";
import { SEARCHABLE_PATTERN_SPACE_OPTIONS } from "@/components/rextora/strategySearch/formDefaults";
import { buildResearchCandidateEvidenceHref } from "@/components/rextora/results/resultsJobUrl";

function ResearchCandidateEvidenceLink({ href, rank }: { href: string | null; rank: number }) {
  if (!href) return null;
  return (
    <Link
      href={href}
      className="inline-flex min-h-8 items-center rounded-md px-2 text-xs font-medium text-sky-200 hover:bg-sky-900/30 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
      data-testid={`agent-research-candidate-evidence-${rank}`}
    >
      저장 결과 상세 보기
    </Link>
  );
}

function researchDurationKo(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return "확인 불가";
  const seconds = Math.floor(value / 1_000);
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}분 ${remainder}초` : `${minutes}분`;
}

function providerTokenCountLabel(input: {
  label: string;
  tokenCount: number;
  reportedRequestCount?: number;
  requestCount: number;
}): string {
  const presentation = providerTokenTotalPresentation(input);
  if (presentation.totalText === "확인 불가") return `${input.label} 토큰 확인 불가`;
  return presentation.coverageText
    ? `${input.label} 확인된 합계 ${presentation.totalText} 토큰 (${presentation.coverageText})`
    : `${input.label} ${presentation.totalText} 토큰`;
}

function providerUsdEstimate(value: number | null): string {
  return value !== null && Number.isFinite(value) && value >= 0
    ? `$${value.toFixed(6)} USD`
    : "확인 불가";
}

function AgentCandidatePairComparisonCard({ facts }: { facts: AgentResponse["facts"] }) {
  const scope = facts.find((fact) => fact.labelKo === "비교 범위");
  const outcome = facts.find((fact) => fact.labelKo === "탐색 내 비교 결과");
  const candidateFacts = facts.filter((fact) => {
    const match = /^후보 (\d+) · .+$/.exec(fact.labelKo);
    if (!match) return false;
    const rank = Number(match[1]);
    return Number.isSafeInteger(rank) && rank >= 1 && rank <= 10;
  });
  const candidateRanks = new Set(candidateFacts.map((fact) =>
    Number(/^후보 (\d+) · /.exec(fact.labelKo)?.[1]),
  ));
  const hasExactlyTwoCandidates = candidateRanks.size === 2;

  if (!scope || !outcome || !hasExactlyTwoCandidates) return null;

  return (
    <section
      className="space-y-3 rounded-xl border border-sky-500/25 bg-slate-900/70 p-3"
      aria-label="탐색 내 후보 비교 근거"
      data-testid="agent-candidate-pair-comparison"
    >
      <div>
        <h3 className="text-sm font-semibold text-slate-100">
          탐색 내 후보 비교
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">
          {sanitizePrimaryUserText(scope.value)}
        </p>
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        {candidateFacts.map((fact) => (
          <div key={fact.labelKo} className="min-w-0 rounded-lg border border-slate-700/70 bg-slate-950/50 p-2.5">
            <dt className="text-xs font-semibold text-sky-200">{sanitizePrimaryUserText(fact.labelKo)}</dt>
            <dd className="mt-1 break-words text-sm leading-relaxed text-slate-200">
              {sanitizePrimaryUserText(fact.value)}
            </dd>
          </div>
        ))}
      </dl>
      <p className="rounded-lg bg-slate-950/60 px-2.5 py-2 text-xs leading-relaxed text-slate-300" data-testid="agent-candidate-pair-comparison-outcome">
        <span className="font-semibold text-slate-200">탐색 내 비교 결과 · </span>
        {sanitizePrimaryUserText(outcome.value)}
      </p>
      <p className="text-[11px] leading-relaxed text-amber-200/80">
        이 결과는 해당 탐색의 평가 구간 비교입니다. 독립 검증, 추천, 우승자 선정 또는 Paper·Live 승인 근거가 아닙니다.
      </p>
    </section>
  );
}

function StreamingAnswer({ text }: { text: string }) {
  const [chars, setChars] = useState(0);

  useEffect(() => {
    let i = 0;
    const step = Math.max(2, Math.ceil(text.length / 40));
    const id = window.setInterval(() => {
      i += step;
      if (i >= text.length) {
        setChars(text.length);
        window.clearInterval(id);
      } else {
        setChars(i);
      }
    }, 16);
    return () => window.clearInterval(id);
  }, [text]);

  const streaming = chars < text.length;
  return (
    <p
      className="whitespace-pre-line font-medium text-slate-50"
      data-streaming={streaming ? "true" : "false"}
    >
      {streaming ? text.slice(0, chars) : text}
      {streaming ? (
        <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-emerald-400/80 align-middle" />
      ) : null}
    </p>
  );
}

const SOURCE_LABELS: Record<string, string> = {
  strategy_store: "전략 저장소",
  backtest_store: "백테스트 저장소",
  strategy_search_jobs: "탐색 작업",
  trading_dashboard: "거래 대시보드",
  risk_engine: "리스크 엔진",
  market_data: "시장 데이터",
  system_status: "시스템 상태",
  paper_session_store: "모의매매 세션",
  lifecycle_context: "현재 화면 컨텍스트",
};

const SOURCE_LINKS: Record<string, string> = {
  strategy_store: "/results#results-section-library",
  backtest_store: "/backtest",
  strategy_search_jobs: "/strategy-search",
  trading_dashboard: "/dashboard",
  risk_engine: "/settings",
  market_data: "/strategy-search",
  system_status: "/settings",
  paper_session_store: "/paper-trading",
  lifecycle_context: "/dashboard",
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function entityHref(
  scope: AgentResponse["scope"] | null | undefined,
): string | null {
  if (!scope) return null;
  if (scope.jobId) {
    return `/results?jobId=${encodeURIComponent(scope.jobId)}`;
  }
  if (scope.runId) {
    return `/backtest?runId=${encodeURIComponent(scope.runId)}`;
  }
  if (scope.strategyId) {
    return `/backtest?strategyId=${encodeURIComponent(scope.strategyId)}`;
  }
  if (scope.paperSessionId) {
    return `/paper-trading?sessionId=${encodeURIComponent(scope.paperSessionId)}`;
  }
  return null;
}

function researchReportFactValue(
  facts: AgentResponse["facts"],
  labelKo: string,
): string | null {
  return facts.find(
    (item) => item.source === "strategy_search_jobs" && item.labelKo === labelKo,
  )?.value ?? null;
}

function AgentBacktestResultCard({
  facts,
  runId,
  variant = "default",
}: {
  facts: AgentResponse["facts"];
  runId?: string | null;
  variant?: "drawer" | "embedded" | "workspace" | "default";
}) {
  const factValue = (labelKo: string) => facts.find(
    (item) => item.source === "backtest_store" && item.labelKo === labelKo,
  )?.value ?? null;
  if (factValue("최근 실행 상태") !== "완료") return null;

  const metrics = [
    ["총 수익률", factValue("총 수익률")],
    ["최대 낙폭(MDD)", factValue("최대 낙폭(MDD)")],
    ["거래 횟수", factValue("거래 횟수")],
    ["승률", factValue("승률")],
    ["수익계수", factValue("수익계수")],
    ["총 거래 비용", factValue("총 거래 비용")],
  ].filter((entry): entry is [string, string] => Boolean(entry[1]));
  if (!metrics.some(([label]) => label === "총 수익률" || label === "최대 낙폭(MDD)")) {
    return null;
  }

  const symbol = factValue("심볼");
  const timeframe = factValue("타임프레임");
  const isWorkspace = variant === "workspace";

  return (
    <section
      className={isWorkspace
        ? "rx-report-surface space-y-3"
        : "space-y-3 rounded-xl border border-sky-500/25 bg-sky-950/20 p-3"}
      aria-label="저장된 백테스트 결과"
      data-testid="agent-backtest-result-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className={isWorkspace ? "text-[16px] font-semibold text-[#f1f3f7]" : "text-sm font-semibold text-sky-100"}>
            저장된 백테스트 결과
          </h3>
          {symbol || timeframe ? (
            <p className={isWorkspace ? "mt-1 text-[13.5px] text-[#c8ced8]" : "mt-1 text-xs text-slate-300"}>
              {[symbol, timeframe].filter(Boolean).join(" · ")}
            </p>
          ) : null}
        </div>
        {runId ? (
          <Link
            href={`/backtest?runId=${encodeURIComponent(runId)}`}
            className="inline-flex min-h-9 items-center rounded-md px-2.5 text-[13.5px] font-medium text-[#8cb8ff] hover:bg-sky-900/40 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
            data-testid="agent-backtest-result-open"
          >
            실행 결과 열기
          </Link>
        ) : null}
      </div>
      <dl className={isWorkspace ? "rx-metric-strip" : "grid grid-cols-2 gap-2 sm:grid-cols-3"}>
        {(isWorkspace ? metrics.slice(0, 4) : metrics).map(([label, value], idx) => {
          const numericColor = isWorkspace && label === "총 수익률"
            ? value.trim().startsWith("-")
              ? "is-rose"
              : "is-mint"
            : "";
          return (
            <div
              key={label}
              className={isWorkspace ? "rx-metric-col" : "min-w-0 rounded-lg bg-slate-950/50 p-2"}
            >
              <dt className={isWorkspace ? "rx-metric-lbl" : "text-[11px] text-slate-400"}>{label}</dt>
              <dd className={isWorkspace
                ? `rx-metric-val ${idx >= 2 ? "is-sm" : ""} ${numericColor}`.trim()
                : "mt-1 break-words text-sm font-semibold tabular-nums text-slate-100"}>
                {sanitizePrimaryUserText(value)}
              </dd>
            </div>
          );
        })}
      </dl>
      {isWorkspace && metrics.length > 4 ? (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13.5px] text-[#c8ced8]">
          {metrics.slice(4).map(([label, value]) => (
            <span key={label}>
              <strong className="font-medium text-[#a0a9b8]">{label}:</strong>{" "}
              <span className="tabular-nums text-[#f1f3f7]">{sanitizePrimaryUserText(value)}</span>
            </span>
          ))}
        </div>
      ) : null}
      <p className={isWorkspace ? "text-[13px] leading-relaxed text-[#a0a9b8]" : "text-[11px] leading-relaxed text-slate-400"}>
        저장된 시뮬레이션 기록입니다. 과거 결과는 미래 성과, 추천 또는 Paper·Live 승인 근거가 아닙니다.
      </p>
    </section>
  );
}

function reportPercent(value: number | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${(value * 100).toFixed(2)}%`
    : "확인 불가";
}

function parameterSensitivityEvidenceLabel(
  evidence: NonNullable<NonNullable<AgentResearchReportCustomerView["candidates"][number]["parameterSensitivityEvidence"]>> | undefined,
): string {
  if (!evidence) return "표본 상세 근거 확인 불가";
  return `개별 표본 ${evidence.passedSampleCount}/${evidence.sampleCount} 통과 · 관측 ${reportPercent(evidence.observedPassRate)} / 요구 ${reportPercent(evidence.minimumPassRate)} 이상 · ${sanitizePrimaryUserText(evidence.dropBasisKo)} 최대 악화율 ${reportPercent(evidence.observedMaximumDropRatio)} / 허용 ${reportPercent(evidence.maximumAllowedDropRatio)} 이하`;
}

function costStressEvidenceLabel(
  evidence: AgentResearchReportCustomerView["candidates"][number]["costStressEvidence"],
): string {
  if (!evidence || evidence.scenarioCount <= 0) return "시나리오 상세 근거 확인 불가";
  const scenarioDetails = evidence.scenarios?.map((scenario) =>
    `${sanitizePrimaryUserText(scenario.scenarioLabelKo)}: ${scenario.passed ? "통과" : "미통과"} · ${scenario.requiredForPass ? "필수" : "참고"} · 수수료 ${scenario.feeMultiplier}배 / 슬리피지 ${scenario.slippageMultiplier}배 / 펀딩 ${scenario.fundingMultiplier}배 / 스프레드 ${scenario.spreadMultiplier}배 / 비용 가드 ${scenario.costGuardKMultiplier}배`,
  );
  return `시나리오 ${evidence.passedScenarioCount}/${evidence.scenarioCount} 통과${scenarioDetails?.length ? ` · ${scenarioDetails.join(" · ")}` : ""}`;
}

function formatResearchUtcRange(fromUtc: string, toUtc: string): string {
  const from = Date.parse(fromUtc);
  const to = Date.parse(toUtc);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return "기간 확인 불가";
  const format = (value: number) => new Date(value).toISOString().slice(0, 16).replace("T", " ");
  return `${format(from)}–${format(to)} UTC`;
}

function reportFixed(value: number | null, digits = 2): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toFixed(digits)
    : "확인 불가";
}

function searchCheckLabel(
  status: "passed" | "failed" | "partial" | "not_recorded" | undefined,
): string {
  if (status === "passed") return "통과 · 탐색 내부";
  if (status === "failed") return "미통과 · 탐색 내부";
  if (status === "partial") return "일부 확인 · 전체 시나리오 근거 부족";
  return "기록 없음";
}

type AgentFollowUpContext = {
  selectedBacktestRunId?: string;
};

function CandidateBacktestFollowUp({
  rank,
  searchGatePassed,
  statusKo,
  validationAvailable,
  validationResume,
  onFollowUp,
}: {
  rank: number;
  searchGatePassed?: boolean;
  statusKo: string;
  validationAvailable: boolean;
  validationResume: boolean;
  onFollowUp?: (text: string, context?: AgentFollowUpContext) => void;
}) {
  const canRequestBacktest = searchGatePassed ?? statusKo.includes("탐색 내부 게이트 통과 · 독립 검증 전");
  if (
    !onFollowUp ||
    !canRequestBacktest
  ) return null;

  return (
    <div className="mt-1 flex flex-wrap gap-1.5">
      <button
        type="button"
        onClick={() => onFollowUp(`후보 ${rank} 백테스트 계획 준비해줘`)}
        aria-label={`후보 ${rank} 백테스트 계획 보기`}
        data-testid={`agent-candidate-backtest-followup-${rank}`}
        className="min-h-8 rounded-md border border-sky-500/30 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition-colors hover:border-sky-400/60 hover:bg-sky-950/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
      >
        백테스트 계획 요청
      </button>
      {validationAvailable ? (
        <button
          type="button"
          onClick={() => onFollowUp(`후보 ${rank} 독립 검증 실행해줘`)}
          aria-label={`후보 ${rank} 독립 검증 ${validationResume ? "재개" : "계획"} 보기`}
          data-testid={`agent-candidate-validation-followup-${rank}`}
          className="min-h-8 rounded-md border border-violet-500/30 px-2.5 py-1 text-[11px] font-medium text-violet-200 transition-colors hover:border-violet-400/60 hover:bg-violet-950/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
        >
          {validationResume ? "독립 검증 이어서 요청" : "독립 검증 계획 요청"}
        </button>
      ) : null}
    </div>
  );
}

function CandidatePaperFollowUp({
  rank,
  available,
  statusKo,
  reasonKo,
  showStatus = true,
  onFollowUp,
}: {
  rank: number;
  available: boolean;
  statusKo?: string;
  reasonKo?: string | null;
  showStatus?: boolean;
  onFollowUp?: (text: string, context?: AgentFollowUpContext) => void;
}) {
  return (
    <div className="mt-1">
      {available && onFollowUp ? (
        <button
          type="button"
          onClick={() => onFollowUp(`후보 ${rank} 모의매매 계획 준비해줘`)}
          aria-label={`검토 후보 ${rank}의 모의매매 준비 계획 확인`}
          data-testid={`agent-candidate-paper-followup-${rank}`}
          className="min-h-8 rounded-md border border-emerald-500/30 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition-colors hover:border-emerald-400/60 hover:bg-emerald-950/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400"
        >
          Paper 준비 계획 검토
        </button>
      ) : null}
      {showStatus ? (
        <p
          className="mt-1 text-[10px] leading-relaxed text-slate-400"
          data-testid={`agent-candidate-paper-status-${rank}`}
        >
          {sanitizePrimaryUserText(statusKo ?? "Paper 준비 상태 확인 불가")}
          {reasonKo ? ` · ${sanitizePrimaryUserText(reasonKo)}` : ""}
        </p>
      ) : null}
    </div>
  );
}

function isHeldOutValidationResumable(report: AgentResponse["researchReport"]): boolean {
  const statusKo = report?.heldOutValidation.statusKo;
  return statusKo === "후보 고정" || statusKo === "데이터 확보";
}

function canRequestHeldOutValidation(
  report: AgentResponse["researchReport"],
  rank: number,
): boolean {
  const statusKo = report?.heldOutValidation.statusKo;
  if (statusKo === "실행 대기") {
    return report?.heldOutValidation.eligibleCandidateRanks?.includes(rank) === true;
  }
  return isHeldOutValidationResumable(report) && report?.heldOutValidation.candidate?.rank === rank;
}

function ResearchReportSummary({
  facts,
  href,
  jobId,
  report,
  onFollowUp,
  variant = "default",
}: {
  facts: AgentResponse["facts"];
  href: string | null;
  jobId: string;
  report: AgentResponse["researchReport"];
  onFollowUp?: (text: string, context?: AgentFollowUpContext) => void;
  variant?: "drawer" | "embedded" | "workspace" | "default";
}) {
  const isWorkspace = variant === "workspace";
  const [activeTab, setActiveTab] = useState<"summary" | "candidates" | "validation" | "provenance" | "all">("summary");
  const [modalCandidateRank, setModalCandidateRank] = useState<number | null>(null);

  useEffect(() => {
    if (modalCandidateRank === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModalCandidateRank(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalCandidateRank]);

  const funnel = researchReportFactValue(facts, "실험 퍼널");
  const validation = researchReportFactValue(facts, "검증 수준");
  const recommendation = researchReportFactValue(facts, "추천 상태");
  const candidateReview = researchReportFactValue(facts, "후보 검토") ?? report?.candidateReviewPolicy?.summaryKo;
  const recommendationPolicy = researchReportFactValue(facts, "추천 정책") ?? report?.recommendationPolicyKo;
  const nextReview = researchReportFactValue(facts, "다음 검토");
  const reportHref = href && report?.isDemoFixture
    ? `${href}${href.includes("?") ? "&" : "?"}demo=1`
    : href;
  const candidateFacts = facts.filter(
    (item) => item.source === "strategy_search_jobs" &&
      (item.labelKo.startsWith("탐색 후보 #") || item.labelKo.startsWith("탐색 후보 · ")),
  );
  if (!funnel || !validation || !recommendation) return null;

  const rows = [
    ["실험 퍼널", funnel],
    ["검증 상태", validation],
    ["추천 상태", recommendation],
    ...(candidateReview ? [["후보 검토", candidateReview]] : []),
    ...(recommendationPolicy ? [["추천 정책", recommendationPolicy]] : []),
    ...(nextReview ? [["다음 검토", nextReview]] : []),
  ];

  const isNoRec =
    recommendation.includes("NO_RECOMMENDATION") ||
    (report != null && report.candidates.length === 0);
  const topCandidate = report?.candidates[0] ?? null;
  const modalCandidate =
    modalCandidateRank !== null
      ? (report?.candidates.find((c) => c.rank === modalCandidateRank) ?? null)
      : null;

  const persistedCount = report?.experiments.persistedTrialCount ?? 0;
  const evaluatedCount = report?.experiments.evaluatedCount ?? 0;
  const gatePassedCount = report?.experiments.gatePassedCount ?? 0;
  const candidateCount = report?.candidates.length ?? candidateFacts.length;
  const funnelMax = Math.max(1, persistedCount, evaluatedCount, gatePassedCount, candidateCount);

  return (
    <ResearchCandidateReviewProvider jobId={jobId}>
    <section
      className={isWorkspace
        ? "@container/agent-report rx-report-surface"
        : "@container/agent-report space-y-2 rounded-xl border border-sky-500/20 bg-sky-950/15 px-3 py-3"}
      aria-label="저장된 탐색 보고서 요약"
      data-testid="agent-research-report-summary"
    >
      <div className={isWorkspace ? "rx-report-header" : "flex flex-wrap items-center justify-between gap-2"}>
        <div>
          <h3 className={isWorkspace ? "text-[20px] font-bold text-[#f1f3f7]" : "text-xs font-semibold text-sky-100"}>
            {isWorkspace && report?.scope
              ? `${report.scope.symbols.map(sanitizePrimaryUserText).join(", ")} · ${sanitizePrimaryUserText(report.scope.timeframe)} 탐색 보고서`
              : "저장된 탐색 보고서"}
          </h3>
          {isWorkspace && report?.scope ? (
            <p className="mt-1 text-[13px] text-[#a0a9b8]">
              {report.scope.analysisStartUtc && report.scope.analysisEndUtc
                ? `${report.scope.analysisStartUtc.slice(0, 10)} ~ ${report.scope.analysisEndUtc.slice(0, 10)} UTC`
                : "저장된 탐색 기록"}
              {" · "}
              {sanitizePrimaryUserText(report.recommendationPolicyVersion ?? "추천 정책 기준")}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {isWorkspace ? (
            <span className={`rx-outcome-badge ${isNoRec ? "is-norec" : "is-review"}`}>
              {isNoRec
                ? "NO_RECOMMENDATION"
                : sanitizePrimaryUserText(recommendation)}
            </span>
          ) : null}
          {reportHref ? (
            <Link
              href={reportHref}
              className="rextora-agent-report-link inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-sky-200 hover:bg-sky-900/30 hover:text-white"
              data-testid="agent-research-report-open-results"
            >
              결과 열기 <FileSearch className="size-3.5" aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      </div>
      {report?.isDemoFixture ? (
        <p
          className="rounded-lg border border-amber-500/30 bg-amber-950/25 px-3 py-2 text-xs leading-relaxed text-amber-100"
          role="note"
          data-testid="agent-research-report-demo-banner"
        >
          데모 예시 데이터입니다. 실제 시장 데이터로 수행한 연구가 아니며, 아래 내용은 검증·추천 또는 Paper/Live 승인 근거가 아닙니다.
        </p>
      ) : null}
      {isWorkspace && report ? (
        <div className="rx-report-tabs" role="tablist" aria-label="탐색 보고서 섹션">
          {([
            ["summary", "요약·평가 퍼널"],
            ["candidates", "후보 비교"],
            ["validation", "검증·과적합 진단"],
            ["provenance", "데이터·비용·한계"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={activeTab === key}
              onClick={() => setActiveTab(key)}
              className={`rx-report-tab ${activeTab === key ? "is-active" : ""}`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {!isWorkspace || !report || activeTab === "summary" || activeTab === "all" ? (
        <>
          {isWorkspace && report ? (
            <div className="rx-funnel-row" aria-label="탐색 평가 퍼널 지표">
              <div className="rx-funnel-step">
                <span>저장 실험 기록</span>
                <strong>{persistedCount.toLocaleString("ko-KR")}개</strong>
                <div className="rx-mini-bar">
                  <i style={{ width: `${Math.round((persistedCount / funnelMax) * 100)}%`, background: "var(--rx-ink-3)" }} />
                </div>
              </div>
              <div className="rx-funnel-step">
                <span>정상 평가 완료</span>
                <strong>{report.experiments.evaluatedCount == null ? "확인 불가" : `${evaluatedCount.toLocaleString("ko-KR")}개`}</strong>
                <div className="rx-mini-bar">
                  <i style={{ width: `${Math.round((evaluatedCount / funnelMax) * 100)}%`, background: "var(--rx-sky)" }} />
                </div>
              </div>
              <div className="rx-funnel-step">
                <span>내부 게이트 통과</span>
                <strong style={{ color: gatePassedCount > 0 ? "var(--rx-brand-ink)" : "var(--rx-ink)" }}>{gatePassedCount.toLocaleString("ko-KR")}개</strong>
                <div className="rx-mini-bar">
                  <i style={{ width: `${Math.round((gatePassedCount / funnelMax) * 100)}%` }} />
                </div>
              </div>
              <div className="rx-funnel-step">
                <span>최종 검토 후보</span>
                <strong style={{ color: candidateCount === 0 ? "var(--rx-warn-ink)" : "var(--rx-ink)" }}>{candidateCount.toLocaleString("ko-KR")}개</strong>
                <div className="rx-mini-bar">
                  <i style={{ width: `${Math.round((candidateCount / funnelMax) * 100)}%`, background: "var(--rx-violet)" }} />
                </div>
              </div>
            </div>
          ) : null}
          {isWorkspace && report && topCandidate ? (
            <div className="rx-chart-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-[14.5px] text-[#f1f3f7]">
                  대표 후보 #{topCandidate.rank} · {sanitizePrimaryUserText(topCandidate.name)}
                </strong>
                <button
                  type="button"
                  onClick={() => setModalCandidateRank(topCandidate.rank)}
                  className="min-h-8 rounded-md border border-white/15 bg-white/[0.04] px-2.5 text-[13px] font-medium text-[#f1f3f7] hover:bg-white/[0.08]"
                >
                  근거·규칙 상세
                </button>
              </div>
              <dl className="rx-metric-strip">
                <div className="rx-metric-col">
                  <dt className="rx-metric-lbl">수익률</dt>
                  <dd className={`rx-metric-val ${topCandidate.metrics.totalReturn != null && topCandidate.metrics.totalReturn < 0 ? "is-rose" : "is-mint"}`}>
                    {reportPercent(topCandidate.metrics.totalReturn)}
                  </dd>
                </div>
                <div className="rx-metric-col">
                  <dt className="rx-metric-lbl">최대 낙폭 (MDD)</dt>
                  <dd className="rx-metric-val">
                    {reportPercent(topCandidate.metrics.mdd)}
                  </dd>
                </div>
                <div className="rx-metric-col">
                  <dt className="rx-metric-lbl">거래 / 승률</dt>
                  <dd className="rx-metric-val is-sm">
                    {topCandidate.metrics.tradeCount ?? "확인 불가"}회 · {reportPercent(topCandidate.metrics.winRate)}
                  </dd>
                </div>
                <div className="rx-metric-col">
                  <dt className="rx-metric-lbl">수익계수</dt>
                  <dd className="rx-metric-val is-sm">
                    {reportFixed(topCandidate.metrics.profitFactor)}
                  </dd>
                </div>
              </dl>
            </div>
          ) : isWorkspace && report && report.candidates.length === 0 ? (
            <div className="rx-chart-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-[14.5px] text-[#f4c978]">
                  NO_RECOMMENDATION · 탈락 사유 분포 ({persistedCount}건 기록 기준)
                </strong>
                <span className="text-[12.5px] text-[#a0a9b8]">기준 미달 후보 자동 제외</span>
              </div>
              {report.experiments.rejectionReasons.length > 0 ? (
                <div className="grid gap-2.5 text-[13.5px] text-[#c8ced8]">
                  {report.experiments.rejectionReasons.slice(0, 4).map((reason) => {
                    const pct = persistedCount > 0 ? Math.min(100, Math.round((reason.count / persistedCount) * 100)) : 0;
                    return (
                      <div key={reason.labelKo}>
                        <div className="flex justify-between gap-2">
                          <span>{sanitizePrimaryUserText(reason.labelKo)}</span>
                          <strong className="tabular-nums text-[#f1f3f7]">{reason.count}건</strong>
                        </div>
                        <div className="rx-mini-bar mt-1">
                          <i style={{ width: `${pct}%`, background: "var(--rx-warn)" }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[13.5px] text-[#c8ced8]">
                  저장된 실험 기록 중 필수 기준을 충족한 검토 가능 후보가 없습니다.
                </p>
              )}
            </div>
          ) : null}
          <dl className={isWorkspace ? "grid gap-2.5 text-[13.5px] @md/agent-report:grid-cols-2" : "grid gap-2 text-xs @md/agent-report:grid-cols-2"}>
            {rows.map(([label, value]) => (
              <div key={label} className={isWorkspace ? "min-w-0 rounded-lg border border-white/[0.08] bg-[#121722] p-2.5" : "min-w-0 rounded-lg bg-slate-950/40 p-2"}>
                <dt className={isWorkspace ? "text-[12.5px] text-[#a0a9b8]" : "text-[11px] text-slate-400"}>{label}</dt>
                <dd className={isWorkspace ? "mt-1 break-words leading-relaxed text-[#f1f3f7]" : "mt-1 break-words leading-relaxed text-slate-200"}>
                  {sanitizePrimaryUserText(value)}
                </dd>
              </div>
            ))}
          </dl>
          {candidateFacts.length ? (
            <div className="space-y-1.5 border-t border-slate-700/60 pt-2.5" data-testid="agent-research-report-candidates">
              <p className={isWorkspace ? "text-[12.5px] text-[#a0a9b8]" : "text-[11px] text-slate-400"}>저장된 후보 요약</p>
              {candidateFacts.slice(0, 3).map((item) => (
                <div key={item.labelKo} className={isWorkspace ? "break-words text-[13.5px] leading-relaxed text-[#c8ced8]" : "break-words text-xs leading-relaxed text-slate-300"}>
                  <p>
                    <span className={isWorkspace ? "text-[#a0a9b8]" : "text-slate-400"}>{sanitizePrimaryUserText(item.labelKo.replace(/^탐색 후보 #(\d+) · /, "후보 $1 · ").replace(/^탐색 후보 · /, ""))} · </span>
                    {sanitizePrimaryUserText(item.value)}
                  </p>
                  {!report?.isDemoFixture && /^탐색 후보 #(\d+) · /.test(item.labelKo) ? (
                    <CandidateBacktestFollowUp
                      rank={Number(item.labelKo.match(/^탐색 후보 #(\d+) · /)?.[1])}
                      statusKo={item.value}
                      validationAvailable={canRequestHeldOutValidation(report, Number(item.labelKo.match(/^탐색 후보 #(\d+) · /)?.[1]))}
                      validationResume={isHeldOutValidationResumable(report)}
                      onFollowUp={onFollowUp}
                    />
                  ) : null}
                </div>
              ))}
              {candidateFacts.length > 3 ? (
                <p className={isWorkspace ? "text-[12.5px] text-[#a0a9b8]" : "text-[11px] text-slate-400"}>
                  후보 {candidateFacts.length}개 전체는 근거 상세에서 확인할 수 있습니다.
                </p>
              ) : null}
            </div>
          ) : null}
          {!report?.isDemoFixture && report?.walkForwardReservation?.statusKo === "예약됨 · 시작 전" && jobId && onFollowUp ? (
            <button
              type="button"
              onClick={() => onFollowUp("저장된 워크포워드 검증 실행해줘")}
              aria-label="예약된 워크포워드 실행 계획 보기"
              data-testid="agent-walkforward-followup"
              className="min-h-9 rounded-md border border-violet-500/30 px-3 py-1.5 text-xs font-medium text-violet-200 transition-colors hover:border-violet-400/60 hover:bg-violet-950/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
            >
              예약된 워크포워드 계획 보기
            </button>
          ) : null}
        </>
      ) : null}
      {report ? (
        <details
          className="group border-t border-slate-700/60 pt-2"
          data-testid="agent-research-report-details"
          open={isWorkspace ? true : undefined}
        >
          <summary
            onClick={isWorkspace
              ? (event) => {
                  event.preventDefault();
                  setActiveTab((prev) => (prev === "all" ? "summary" : "all"));
                }
              : undefined}
            className={isWorkspace
              ? "min-h-10 cursor-pointer list-none rounded-md py-2 text-[13.5px] font-medium text-[#8cb8ff] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
              : "min-h-10 cursor-pointer list-none rounded-md py-2 text-xs font-medium text-sky-200 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"}
          >
            상세 연구 보고서 보기{isWorkspace ? (activeTab === "all" ? " (요약·탭 보기 전환)" : " (전체 섹션 펼치기)") : ""}
          </summary>
          <div className="agent-research-report-body space-y-4 pb-1 pt-2 text-xs" data-testid="agent-research-report-body">
            <div className={isWorkspace && activeTab !== "provenance" && activeTab !== "all" ? "rx-report-tab-hidden" : "space-y-4"}>
            <section className="space-y-1" aria-label="연구 범위">
              <h4 className="font-semibold text-slate-200">연구 범위</h4>
              {report.searchName ? <p className="text-slate-300">{sanitizePrimaryUserText(report.searchName)}</p> : null}
              {report.objectiveKo ? <p className="whitespace-pre-line text-slate-300">{sanitizePrimaryUserText(report.objectiveKo)}</p> : null}
              {report.rankingBasis ? (
                <p className="text-slate-400" data-testid="agent-research-ranking-basis">
                  탐색 순위: {sanitizePrimaryUserText(report.rankingBasis.labelKo)} · {sanitizePrimaryUserText(report.rankingBasis.scopeKo)}. {sanitizePrimaryUserText(report.rankingBasis.finalReviewKo)}
                </p>
              ) : null}
              <p className="text-slate-400">
                {report.scope.symbols.map(sanitizePrimaryUserText).join(" · ")} · {sanitizePrimaryUserText(report.scope.timeframe)}
                {report.scope.analysisStartUtc && report.scope.analysisEndUtc
                  ? ` · ${report.scope.analysisStartUtc.slice(0, 10)} ~ ${report.scope.analysisEndUtc.slice(0, 10)} UTC`
                  : " · 분석 기간 확인 불가"}
              </p>
              <p className="text-slate-400">{sanitizePrimaryUserText(report.outcomeKo)}</p>
            </section>

            {report.execution ? (
              <section
                className="space-y-2 rounded-lg border border-slate-700/70 bg-slate-950/35 p-2"
                aria-label="실행 한도 및 사용량"
                data-testid="agent-research-report-execution"
              >
                <h4 className="font-semibold text-slate-200">실행 한도 및 사용량</h4>
                <dl className="grid gap-2 text-slate-400 @md/agent-report:grid-cols-2">
                  <div>
                    <dt className="text-[11px] text-slate-400">탐색 깊이</dt>
                    <dd>{report.execution.depthProfile === "fast" ? "빠른 탐색" : report.execution.depthProfile === "standard" ? "표준 탐색" : report.execution.depthProfile === "deep" ? "심층 탐색" : "확인 불가"}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">초기 후보 예산</dt>
                    <dd>{report.execution.candidateBudget === null ? "확인 불가" : `${report.execution.candidateBudget}개`}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">최대 실험 수</dt>
                    <dd>{report.execution.maxExperiments === null ? "확인 불가" : `${report.execution.maxExperiments.toLocaleString()}회`}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">단계별 배치 한도</dt>
                    <dd>{report.execution.stageBatchSize === null ? "확인 불가" : `${report.execution.stageBatchSize}개`}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">최대 실행 시간</dt>
                    <dd>
                      {report.execution.runtimeLimitStatus === "configured"
                        ? researchDurationKo(report.execution.maxRuntimeMs)
                        : report.execution.runtimeLimitStatus === "not_set"
                          ? "시간 제한 미설정"
                          : "기록 확인 불가"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">실제 활성 실행 시간</dt>
                    <dd>{researchDurationKo(report.execution.activeElapsedMs)}</dd>
                  </div>
                </dl>
                <p className="text-[11px] leading-relaxed text-slate-400" data-testid="agent-research-report-compute-cost">
                  {report.execution.computeCostStatus === "not_priced" || report.execution.computeCostUsd === null
                    ? "탐색 계산 금액은 확인된 단가가 없어 산출하지 않았습니다. 0원이라는 뜻이 아닙니다."
                    : "탐색 계산 비용을 확인할 수 없습니다."}
                </p>
              </section>
            ) : null}

            {report.strategyFollowUpEvidence ? (
              <section
                className="mb-4 rounded-xl border border-sky-400/20 bg-sky-400/5 p-4"
                data-testid="agent-research-strategy-follow-up-evidence"
              >
                <div className="text-sm font-semibold text-sky-100">후속 탐색의 기준 전략</div>
                <p className="mt-1 text-sm text-slate-300">
                  {sanitizePrimaryUserText(report.strategyFollowUpEvidence.strategyName)} · {sanitizePrimaryUserText(report.strategyFollowUpEvidence.strategyType)}
                </p>
                <p className="mt-2 text-xs text-slate-400">
                  이 정보는 탐색 출처를 설명하며, 해당 전략의 성과 검증이나 추천을 의미하지 않습니다.
                </p>
              </section>
            ) : null}
            {report.paperFollowUpEvidence ? (
              <section
                className="space-y-2 rounded-lg border border-emerald-500/20 bg-emerald-950/10 p-2"
                aria-label="Paper 후속 탐색 근거"
                data-testid="agent-research-paper-follow-up-evidence"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h4 className="font-semibold text-emerald-100">모의매매 후속 탐색 근거</h4>
                    <p className="text-slate-400">
                      {sanitizePrimaryUserText(report.paperFollowUpEvidence.strategyName)} · {sanitizePrimaryUserText(report.paperFollowUpEvidence.symbol)} · {sanitizePrimaryUserText(report.paperFollowUpEvidence.timeframe)}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      탐색 생성 시점 {sanitizePrimaryUserText(report.paperFollowUpEvidence.capturedAt)} · 세션 갱신 {sanitizePrimaryUserText(report.paperFollowUpEvidence.sessionUpdatedAt)} (UTC)
                    </p>
                  </div>
                  <Link
                    href={`/paper-trading?sessionId=${encodeURIComponent(report.paperFollowUpEvidence.paperSessionId)}`}
                    className="inline-flex min-h-8 items-center rounded-md px-2 text-xs font-medium text-emerald-200 hover:bg-emerald-900/30 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400"
                    data-testid="agent-research-paper-source-link"
                  >
                    Paper 세션 보기
                  </Link>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-[11px] @lg/agent-report:grid-cols-4">
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">실현 손익</dt>
                    <dd className="mt-1 text-slate-200">{report.paperFollowUpEvidence.paperMetrics.realizedPnl == null ? "확인 불가" : `${report.paperFollowUpEvidence.paperMetrics.realizedPnl.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT`}</dd>
                  </div>
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">미실현 손익</dt>
                    <dd className="mt-1 text-slate-200">{report.paperFollowUpEvidence.paperMetrics.unrealizedPnl == null ? "확인 불가" : `${report.paperFollowUpEvidence.paperMetrics.unrealizedPnl.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT`}</dd>
                  </div>
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">Paper 거래 수</dt>
                    <dd className="mt-1 text-slate-200">{report.paperFollowUpEvidence.paperMetrics.tradeCount == null ? "확인 불가" : report.paperFollowUpEvidence.paperMetrics.tradeCount.toLocaleString()}</dd>
                  </div>
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">실현 최대 낙폭</dt>
                    <dd className="mt-1 text-slate-200">{report.paperFollowUpEvidence.paperMetrics.realizedMaxDrawdownPct == null ? "확인 불가" : `${report.paperFollowUpEvidence.paperMetrics.realizedMaxDrawdownPct.toFixed(2)}%`}</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/60 pt-2 text-[11px]">
                  <p className="text-slate-400">
                    연결 백테스트 기준: {report.paperFollowUpEvidence.backtestBaseline.status === "verified"
                      ? `${report.paperFollowUpEvidence.backtestBaseline.metrics.tradeCount == null ? "거래 수 확인 불가" : `거래 ${report.paperFollowUpEvidence.backtestBaseline.metrics.tradeCount.toLocaleString()}회`} · MDD ${report.paperFollowUpEvidence.backtestBaseline.metrics.mdd == null ? "확인 불가" : `${(Math.abs(report.paperFollowUpEvidence.backtestBaseline.metrics.mdd) * 100).toFixed(2)}%`}`
                      : report.paperFollowUpEvidence.backtestBaseline.status === "not_linked"
                        ? "연결된 백테스트가 없습니다."
                        : "검증된 백테스트 기준을 확인할 수 없습니다."}
                  </p>
                  {report.paperFollowUpEvidence.backtestBaseline.status === "verified" ? (
                    <Link
                      href={`/backtest?runId=${encodeURIComponent(report.paperFollowUpEvidence.backtestBaseline.runId)}`}
                      className="text-sky-200 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                      data-testid="agent-research-paper-baseline-link"
                    >
                      기준 백테스트 보기
                    </Link>
                  ) : null}
                </div>
                <p className="text-[10px] leading-relaxed text-slate-400">
                  이 값은 탐색 생성 시점에 저장된 Paper 스냅샷입니다. 이후 세션 변동을 반영하지 않으며 Paper 승인이나 Live 권한을 의미하지 않습니다.
                </p>
              </section>
            ) : null}

            {report.backtestFollowUpEvidence ? (
              <section
                className="space-y-2 rounded-lg border border-sky-500/20 bg-sky-950/10 p-2"
                aria-label="백테스트 후속 탐색 근거"
                data-testid="agent-research-backtest-follow-up-evidence"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h4 className="font-semibold text-sky-100">기준 백테스트 근거</h4>
                    <p className="text-slate-300">
                      {sanitizePrimaryUserText(report.backtestFollowUpEvidence.strategyName)} · {sanitizePrimaryUserText(report.backtestFollowUpEvidence.symbol)} · {sanitizePrimaryUserText(report.backtestFollowUpEvidence.timeframe)}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      분석 구간 {report.backtestFollowUpEvidence.period.from
                        ? sanitizePrimaryUserText(report.backtestFollowUpEvidence.period.from.slice(0, 10))
                        : "시작일 확인 불가"} ~ {report.backtestFollowUpEvidence.period.to
                        ? sanitizePrimaryUserText(report.backtestFollowUpEvidence.period.to.slice(0, 10))
                        : "종료일 확인 불가"} UTC · 완료 {sanitizePrimaryUserText(report.backtestFollowUpEvidence.completedAt)}
                    </p>
                  </div>
                  <Link
                    href={`/backtest?runId=${encodeURIComponent(report.backtestFollowUpEvidence.backtestRunId)}`}
                    className="inline-flex min-h-8 items-center rounded-md px-2 text-xs font-medium text-sky-200 hover:bg-sky-900/30 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                    data-testid="agent-research-backtest-source-link"
                  >
                    백테스트 보기
                  </Link>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-[11px] @lg/agent-report:grid-cols-3">
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">총수익률</dt>
                    <dd className="mt-1 text-slate-200">{(report.backtestFollowUpEvidence.metrics.totalReturn * 100).toFixed(2)}%</dd>
                  </div>
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">최대 낙폭</dt>
                    <dd className="mt-1 text-slate-200">{(Math.abs(report.backtestFollowUpEvidence.metrics.mdd) * 100).toFixed(2)}%</dd>
                  </div>
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">거래 수</dt>
                    <dd className="mt-1 text-slate-200">{report.backtestFollowUpEvidence.metrics.tradeCount.toLocaleString()}</dd>
                  </div>
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">승률</dt>
                    <dd className="mt-1 text-slate-200">{(report.backtestFollowUpEvidence.metrics.winRate * 100).toFixed(1)}%</dd>
                  </div>
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">수익계수</dt>
                    <dd className="mt-1 text-slate-200">{report.backtestFollowUpEvidence.metrics.profitFactor.toFixed(2)}</dd>
                  </div>
                  <div className="rounded bg-slate-950/50 p-2">
                    <dt className="text-slate-400">총 비용</dt>
                    <dd className="mt-1 text-slate-200">{report.backtestFollowUpEvidence.metrics.totalCostUsdt == null
                      ? "확인 불가"
                      : `${report.backtestFollowUpEvidence.metrics.totalCostUsdt.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT`}</dd>
                  </div>
                </dl>
                <p className="text-[10px] leading-relaxed text-slate-400">
                  Binance 데이터 {report.backtestFollowUpEvidence.dataEvidence.candleCount.toLocaleString()}개 · 엔진 {sanitizePrimaryUserText(report.backtestFollowUpEvidence.engineVersion)}. 이 요약은 후속 탐색을 만든 시점의 저장된 백테스트이며 Paper 승인이나 Live 권한을 의미하지 않습니다.
                </p>
              </section>
            ) : null}

            {report.dataEvidence ? <section
              className="space-y-2 rounded-lg border border-slate-700/60 bg-slate-950/30 p-2"
              aria-label="입력 데이터 출처와 범위"
              data-testid="agent-research-report-input-data"
            >
              <div>
                <h4 className="font-semibold text-slate-200">입력 데이터 출처와 범위</h4>
                <p className="text-slate-400">
                  {report.dataEvidence.status === "captured"
                    ? "전체 평가 입력의 저장 증거가 확인되었습니다."
                    : report.dataEvidence.status === "partial"
                      ? "일부 입력 범위만 확인되었습니다. 전체 재현 증거로 간주하지 마세요."
                      : "저장된 입력 범위 증거를 확인할 수 없습니다."}
                  {report.dataEvidence.sourceLabelKo
                    ? ` · ${sanitizePrimaryUserText(report.dataEvidence.sourceLabelKo)}`
                    : " · 데이터 출처 확인 불가"}
                </p>
              </div>
              {report.dataEvidence.windows.length ? (
                <ul className="space-y-1" data-testid="agent-research-report-input-data-windows">
                  {report.dataEvidence.windows.map((window) => (
                    <li
                      key={`${window.symbol}:${window.timeframe}:${window.windowNumber}`}
                      className="rounded bg-slate-950/50 px-2 py-1.5 text-slate-400"
                    >
                      <p className="text-slate-200">
                        {sanitizePrimaryUserText(window.symbol)} · {sanitizePrimaryUserText(window.timeframe)} · 평가 구간 {window.windowNumber}
                      </p>
                      <p>
                        요청 {formatResearchUtcRange(window.requestedFromUtc, window.requestedToUtc)}
                        {window.actualFirstCandleUtc && window.actualLastCandleUtc
                          ? ` · 실제 캔들 ${formatResearchUtcRange(window.actualFirstCandleUtc, window.actualLastCandleUtc)}`
                          : " · 실제 캔들 범위 확인 불가"}
                        {` · ${window.candleCount.toLocaleString()}개`}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-slate-400">표시할 평가 구간별 캔들 증거가 없습니다.</p>
              )}
            </section> : (
              <section
                className="rounded-lg border border-slate-700/60 bg-slate-950/30 p-2"
                aria-label="입력 데이터 출처와 범위"
                data-testid="agent-research-report-input-data"
              >
                <h4 className="font-semibold text-slate-200">입력 데이터 출처와 범위</h4>
                <p className="text-slate-400">이전 보고서 형식에는 입력 데이터 출처별 증거가 없습니다.</p>
              </section>
            )}

            <section
              className="space-y-2 rounded-lg border border-slate-700/60 bg-slate-950/30 p-2"
              aria-label="요구사항과 설정 출처"
              data-testid="agent-research-report-setting-provenance"
            >
              <h4 className="font-semibold text-slate-200">사용자 요구사항과 설정 출처</h4>
              {report.settingProvenance.status === "unavailable" ? (
                <p className="text-amber-200">이 탐색은 이전 형식이거나 출처 기록이 없어 사용자 요구사항과 기본 설정의 구분을 확인할 수 없습니다.</p>
              ) : report.settingProvenance.status === "mismatch" ? (
                <p className="text-amber-200">저장된 출처 기록이 현재 실행 설정과 일치하지 않아 해당 출처를 신뢰하지 않았습니다.</p>
              ) : (
                <>
                  {report.settingProvenance.explicitRequirements.length ? (
                    <ul className="space-y-1">
                      {report.settingProvenance.explicitRequirements.map((requirement) => (
                        <li key={requirement.key} className="flex flex-wrap justify-between gap-x-3 gap-y-1 rounded bg-slate-950/40 px-2 py-1.5 text-slate-300">
                          <span>{sanitizePrimaryUserText(requirement.labelKo)} · 요청 {sanitizePrimaryUserText(requirement.requestedValueKo)}</span>
                          <span className={requirement.status === "applied" ? "text-emerald-200" : "text-rose-200"}>
                            {requirement.status === "applied"
                              ? `적용 확인 · ${sanitizePrimaryUserText(requirement.appliedValueKo ?? "")}`
                              : `요청값 적용 확인 안 됨 · ${sanitizePrimaryUserText(requirement.appliedValueKo ?? "값 없음")}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-slate-400">지원되는 명시적 수치·기간·비용 요구사항을 탐지하지 못했습니다. 원문 목표만으로 제약이 적용됐다고 간주하지 않습니다.</p>
                  )}
                  {report.settingProvenance.knownDefaults.length ? (
                    <div className="space-y-1">
                      <p className="font-medium text-slate-300">확인된 기본 설정</p>
                      <ul className="space-y-1 text-slate-400">
                        {report.settingProvenance.knownDefaults.map((setting) => (
                          <li key={setting.key}>{sanitizePrimaryUserText(setting.labelKo)}: {sanitizePrimaryUserText(setting.valueKo)} · {sanitizePrimaryUserText(setting.reasonKo)}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {report.settingProvenance.settingSources?.length ? (
                    <div className="space-y-1" data-testid="agent-research-report-setting-sources">
                      <p className="font-medium text-slate-300">계획 설정 출처</p>
                      <ul className="space-y-1 text-slate-400">
                        {report.settingProvenance.settingSources.map((setting, index) => {
                          const originLabels = {
                            user_requirement: "사용자 요구",
                            verified_default: "기본값",
                            inherited_context: "이전 연구/대화 맥락",
                            planner_assumption: "계획 가정",
                            supporting_evidence: "보조 근거",
                            unknown: "출처 불명",
                          } as const;
                          const statusLabels = {
                            applied: "적용 확인",
                            mismatch: "저장 설정과 불일치",
                            unverifiable: "적용 여부 확인 불가",
                          } as const;
                          return (
                            <li key={`${setting.key}:${index}`}>
                              {sanitizePrimaryUserText(setting.key)} · {originLabels[setting.origin]} · {sanitizePrimaryUserText(setting.valueKo)} · {statusLabels[setting.status]}
                              {setting.reasonKo ? ` — ${sanitizePrimaryUserText(setting.reasonKo)}` : ""}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : null}
                  {report.settingProvenance.unresolvedRequirements.length ? (
                    <p className="text-amber-200">해석되지 않아 실행 설정에 연결되지 않은 요구사항: {report.settingProvenance.unresolvedRequirements.map(sanitizePrimaryUserText).join(" · ")}</p>
                  ) : null}
                  {report.settingProvenance.otherSettingsSource === "not_recorded" ? (
                    <p className="text-slate-400">기타 설정은 저장되어 있지만, 사용자 지정인지 기본값인지 출처가 기록되지 않았습니다.</p>
                  ) : null}
                </>
              )}
            </section>

            {report.limitationsKo?.length ? (
              <section
                className="space-y-1 rounded-lg border border-amber-500/25 bg-amber-950/10 p-2"
                aria-label="연구 한계와 주의사항"
                data-testid="agent-research-report-limitations"
              >
                <h4 className="font-semibold text-amber-100">연구 한계와 주의사항</h4>
                <ul className="list-inside list-disc space-y-1 text-amber-100/80">
                  {report.limitationsKo.map((limitation, index) => (
                    <li key={`${index}:${limitation}`}>
                      {sanitizePrimaryUserText(limitation)}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {report.researchHypotheses?.length ? (
              <section
                className="space-y-2 rounded-lg border border-violet-500/20 bg-violet-950/10 p-2"
                aria-label="연구 가설과 탐색 연결"
                data-testid="agent-research-report-hypothesis-links"
              >
                <div>
                  <h4 className="font-semibold text-violet-100">연구 가설과 탐색 연결</h4>
                  <p className="mt-1 text-[11px] leading-relaxed text-violet-100/75">
                    자연어 가설과 인과 설명은 미검증 상태입니다. 명시된 탐색 내부 개수 기준과 완전한 저장 근거가 모두 일치할 때만 그 기준의 결과를 별도로 표시합니다. 이는 전략 추천이나 독립 검증이 아닙니다.
                  </p>
                </div>
                {report.researchHypotheses.map((hypothesis, index) => (
                  <article
                    key={`${index}:${hypothesis.titleKo}`}
                    className="space-y-1 border-t border-violet-400/10 pt-2"
                    data-testid="agent-research-report-hypothesis-link"
                  >
                    <h5 className="font-medium text-slate-100">{sanitizePrimaryUserText(hypothesis.titleKo)}</h5>
                    <p className="text-xs text-violet-200/70">
                      {hypothesis.origin === "local_fallback"
                        ? "생성 출처: 로컬 규칙 기반 초안 · 외부 AI 모델이 생성한 내용이 아닙니다."
                        : hypothesis.origin === "provider_model"
                          ? "생성 출처: AI 모델 제안 · 실행 전 검증이 필요한 가설입니다."
                          : "생성 출처: 확인 불가 · 이 기록에는 생성 경로가 저장되어 있지 않습니다."}
                    </p>
                    <p className="text-slate-300">{sanitizePrimaryUserText(hypothesis.hypothesisKo)}</p>
                    <p className="text-slate-400">검증 가능한 예측: {sanitizePrimaryUserText(hypothesis.testablePredictionKo)}</p>
                    <p className="text-slate-400">기각 기준(미검증): {sanitizePrimaryUserText(hypothesis.falsificationCriteriaKo)}</p>
                    <p className="text-xs text-violet-200">
                      연결 영역: {sanitizePrimaryUserText(hypothesis.patternSpaceLabelKo)} · 고유 후보 평가 {hypothesis.searchEvaluatedCount ?? "확인 불가"}{hypothesis.searchEvaluatedCount === null ? "" : "개"} · {sanitizePrimaryUserText(hypothesis.searchSpaceStatusKo)}
                    </p>
                    <p className="text-xs text-violet-100/80">
                      {hypothesis.searchSpaceEvidence?.coverage === "not_mapped"
                        ? "가설이 탐색 영역에 연결되지 않아 실험 수와 결과를 귀속하지 않습니다."
                        : hypothesis.searchSpaceEvidence?.coverage === "complete"
                        ? `저장 실험 직접 귀속 ${hypothesis.searchSpaceEvidence.evaluatedTrialCount ?? 0}개 · 탐색 내부 게이트 통과 ${hypothesis.searchSpaceEvidence.gatePassedTrialCount ?? 0}개`
                        : hypothesis.searchSpaceEvidence?.coverage === "partial"
                          ? "일부 저장 실험에 Search 영역 연결이 없어 패밀리별 실험·통과 수를 표시하지 않습니다."
                          : "저장 실험의 Search 영역 연결 근거를 확인할 수 없습니다."}
                    </p>
                    {hypothesis.outcomeEvaluation ? (
                      <div
                        className="space-y-1 rounded-md border border-violet-300/15 bg-slate-950/45 p-2 text-xs"
                        data-testid="agent-research-hypothesis-outcome"
                      >
                        <p className="font-medium text-violet-100">
                          탐색 내부 예측 기준 · {hypothesis.outcomeEvaluation.status === "prediction_met"
                            ? "충족"
                            : hypothesis.outcomeEvaluation.status === "prediction_not_met"
                              ? "미충족"
                              : "판정 불가"}
                        </p>
                        <p className="text-slate-300">{sanitizePrimaryUserText(hypothesis.outcomeEvaluation.criteriaKo)} · {sanitizePrimaryUserText(hypothesis.outcomeEvaluation.explanationKo)}</p>
                        <p className="text-slate-400">{sanitizePrimaryUserText(hypothesis.outcomeEvaluation.limitationKo)}</p>
                      </div>
                    ) : null}
                  </article>
                ))}
              </section>
            ) : null}

            <section
              className="space-y-1 rounded-lg border border-amber-500/25 bg-amber-950/15 p-2"
              aria-label="사용자 검토 후보 목록 정책 상태"
              data-testid="agent-research-recommendation-policy"
            >
              <h4 className="font-semibold text-amber-100">
                사용자 검토 후보 정책 · {sanitizePrimaryUserText(report.recommendationPolicyVersion ?? "기존 보고서")}
              </h4>
              <p className="text-amber-100/80">{sanitizePrimaryUserText(report.recommendationPolicyKo)}</p>
            </section>

            {report.candidateReviewPolicy ? (
              <section
                className="space-y-2 rounded-lg border border-sky-500/25 bg-sky-950/15 p-2"
                aria-label="후보 사용자 검토 정책"
                data-testid="agent-research-candidate-review-policy"
              >
                <div>
                  <h4 className="font-semibold text-sky-100">사용자 검토 정책 · {sanitizePrimaryUserText(report.candidateReviewPolicy.version)}</h4>
                  <p className="mt-1 text-sky-100/80">{sanitizePrimaryUserText(report.candidateReviewPolicy.summaryKo)}</p>
                </div>
                <ul className="list-inside list-disc space-y-1 text-[11px] leading-relaxed text-slate-400">
                  {report.candidateReviewPolicy.criteriaKo.map((criterion) => (
                    <li key={criterion}>{sanitizePrimaryUserText(criterion)}</li>
                  ))}
                </ul>
              </section>
            ) : null}

            </div>
            <div className={isWorkspace && activeTab !== "candidates" && activeTab !== "all" ? "rx-report-tab-hidden" : "space-y-4"}>
              {isWorkspace && report.candidates.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {report.candidates.map((candidate) => (
                    <button
                      key={`modal-btn-${candidate.rank}`}
                      type="button"
                      onClick={() => setModalCandidateRank(candidate.rank)}
                      className="min-h-9 rounded-lg border border-white/15 bg-[#121722] px-3 py-1.5 text-[13px] font-medium text-[#f1f3f7] hover:bg-white/[0.08]"
                    >
                      후보 #{candidate.rank} 근거·규칙 상세
                    </button>
                  ))}
                </div>
              ) : null}
            <section className="space-y-2" aria-label="실험 결과">
              <h4 className="font-semibold text-slate-200">실험 결과</h4>
              <p className="text-slate-300">
                저장 실험 기록 {report.experiments.persistedTrialCount}개 · 평가 {report.experiments.evaluatedCount == null ? "수 확인 불가" : `${report.experiments.evaluatedCount}개`} · 내부 게이트 통과 {report.experiments.gatePassedCount}개 · 파라미터 연결 확인 불가 {report.experiments.unverifiedIdentityCount}개 · 평가 구간 결과 확인 불가 {report.experiments.incompleteEvaluationCount}개 · 통과하지 못한 기록 {report.experiments.rejectedTrialCount}개 · 원인 분류 불가 {report.experiments.unclassifiedFailureCount}개
              </p>
              {report.experiments.rejectionReasons.length ? (
                <ul className="list-inside list-disc space-y-1 text-slate-400">
                  {report.experiments.rejectionReasons.map((reason) => (
                    <li key={reason.labelKo}>{sanitizePrimaryUserText(reason.labelKo)} {reason.count}건</li>
                  ))}
                </ul>
              ) : null}
              {report.experiments.rejectedTrialCount > 0 || report.rejectedTrials?.length ? (
                <section
                  className="space-y-2 rounded-lg border border-rose-500/20 bg-rose-950/10 p-2"
                  aria-label="통과하지 못한 탐색 기록"
                  data-testid="agent-research-rejected-trials"
                >
                  <div>
                    <h5 className="font-medium text-rose-100">통과하지 못한 탐색 기록</h5>
                    <p className="text-[11px] leading-relaxed text-slate-400">
                      아래 상세 항목은 저장된 Search 평가에서 내부 기준을 통과하지 못했습니다. 추천 후보나 Paper 승인 대상이 아닙니다.
                    </p>
                  </div>
                  {(report.rejectedTrials ?? []).length ? (
                    <ul className="space-y-1">
                      {(report.rejectedTrials ?? []).map((trial) => (
                        <li key={`${trial.attempt}:${trial.name}`} className="rounded-md bg-slate-950/50 p-2">
                          <p className="font-medium text-slate-200">
                            시도 {trial.attempt} · {sanitizePrimaryUserText(trial.name)}
                            {trial.searchSpaceLabelKo ? ` · ${sanitizePrimaryUserText(trial.searchSpaceLabelKo)}` : " · 탐색 영역 미기록"}
                            {` · ${trial.symbols.map(sanitizePrimaryUserText).join(" · ")} · ${sanitizePrimaryUserText(trial.timeframe)}`}
                          </p>
                          <p className="mt-1 text-slate-400">
                            {trial.rejectionReasonsKo.map(sanitizePrimaryUserText).join(" · ")}
                          </p>
                          {trial.marketResults?.length ? (
                            <div
                              className="mt-2 rounded-md border border-slate-700/60 bg-slate-900/60 p-2"
                              aria-label={`시도 ${trial.attempt} 시장별 저장 결과`}
                              data-testid={`agent-research-rejected-market-results-${trial.attempt}`}
                            >
                              <p className="text-[11px] leading-relaxed text-slate-400">
                                시장·평가 구간별 저장 지표입니다. 시장 간 합산 수치나 후보 추천을 뜻하지 않습니다.
                              </p>
                              <ul className="mt-2 grid gap-2 @md/agent-report:grid-cols-2">
                                {trial.marketResults.map((result, index) => (
                                  <li
                                    key={`${result.symbol}:${result.windowNumber}:${index}`}
                                    className="rounded border border-slate-700/60 bg-slate-950/50 p-2 text-xs"
                                  >
                                    <p className="font-medium text-slate-200">
                                      {sanitizePrimaryUserText(result.symbol)} · {sanitizePrimaryUserText(result.windowLabel || `평가 구간 ${result.windowNumber}`)}
                                      {result.requiredForPass === true ? " · 통과 필수" : result.requiredForPass === false ? " · 참고 구간" : " · 필수 여부 확인 불가"}
                                    </p>
                                    {result.requestedFromUtc && result.requestedToUtc ? (
                                      <p className="mt-1 text-slate-400">
                                        요청 기간 {formatResearchUtcRange(result.requestedFromUtc, result.requestedToUtc)}
                                      </p>
                                    ) : null}
                                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-slate-300">
                                      <div><dt className="text-slate-500">수익률</dt><dd className="tabular-nums">{reportPercent(result.totalReturn)}</dd></div>
                                      <div><dt className="text-slate-500">MDD</dt><dd className="tabular-nums">{reportPercent(result.mdd)}</dd></div>
                                      <div><dt className="text-slate-500">거래 수</dt><dd className="tabular-nums">{result.tradeCount ?? "확인 불가"}</dd></div>
                                      <div><dt className="text-slate-500">승률</dt><dd className="tabular-nums">{reportPercent(result.winRate)}</dd></div>
                                      <div><dt className="text-slate-500">수익계수</dt><dd className="tabular-nums">{reportFixed(result.profitFactor)}</dd></div>
                                      <div><dt className="text-slate-500">저장 거래비용</dt><dd className="tabular-nums">{result.totalCost == null ? "확인 불가" : reportFixed(result.totalCost)}</dd></div>
                                    </dl>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                          {trial.costStressEvidence ? (
                            <p
                              className="mt-1 text-xs leading-relaxed text-amber-100/80"
                              data-testid={`agent-research-cost-stress-evidence-${trial.attempt}`}
                            >
                              비용 스트레스 {searchCheckLabel(trial.searchChecks.costStress)} · {costStressEvidenceLabel(trial.costStressEvidence)}
                            </p>
                          ) : null}
                          {trial.parameterSensitivityEvidence ? (
                            <p
                              className="mt-1 text-xs leading-relaxed text-amber-100/80"
                              data-testid={`agent-research-jitter-evidence-${trial.attempt}`}
                            >
                              파라미터 민감도 집계: 개별 표본 통과 {trial.parameterSensitivityEvidence.passedSampleCount}/{trial.parameterSensitivityEvidence.sampleCount}
                              {" "}(관측 {reportPercent(trial.parameterSensitivityEvidence.observedPassRate)}, 요구 {reportPercent(trial.parameterSensitivityEvidence.minimumPassRate)} 이상)
                              {" · "}{sanitizePrimaryUserText(trial.parameterSensitivityEvidence.dropBasisKo)} 기준 최대 악화율 {reportPercent(trial.parameterSensitivityEvidence.observedMaximumDropRatio)}
                              {" "}(허용 {reportPercent(trial.parameterSensitivityEvidence.maximumAllowedDropRatio)} 이하)
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {report.experiments.rejectedTrialCount > (report.rejectedTrials ?? []).length ? (
                    <p className="text-[11px] leading-relaxed text-amber-100/80" data-testid="agent-research-rejected-detail-gap">
                      개별 상세 {report.rejectedTrials?.length ?? 0}건 · 상세 근거가 부족해 목록에서 제외된 기록 {Math.max(0, report.experiments.rejectedTrialCount - (report.rejectedTrials?.length ?? 0))}건입니다. 제외된 기록도 위 통과 실패 집계에는 포함되어 있습니다.
                    </p>
                  ) : null}
                </section>
              ) : null}
              {report.candidates.some((candidate) => candidate.marketResults?.length) ? (
                <section
                  className="space-y-3"
                  aria-label="시장별 탐색 후보 결과"
                  data-testid="agent-research-market-candidate-results"
                >
                  <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-3">
                    <h4 className="font-semibold text-amber-100">시장별 저장 결과</h4>
                    <p className="mt-1 text-[11px] leading-relaxed text-amber-100/80">
                      각 종목과 평가 구간의 실제 저장 지표를 따로 표시합니다. 여러 시장을 하나의 수익률·위험 수치로 합산하거나 후보 추천·검토 자격으로 판단하는 정책은 아직 없습니다.
                    </p>
                  </div>
                  <ul className="space-y-3">
                    {report.candidates.map((candidate) => (
                      <li key={`${candidate.rank}:${candidate.name}:${candidate.symbol}`} className="rounded-lg border border-slate-700/70 bg-slate-950/50 p-3">
                        <div className="flex flex-wrap justify-between gap-1">
                          <span className="font-medium text-slate-200">후보 {candidate.rank} · {sanitizePrimaryUserText(candidate.name)} · {sanitizePrimaryUserText(candidate.symbols?.join(", ") || candidate.symbol)} · {sanitizePrimaryUserText(candidate.timeframe)}</span>
                          <span className="text-slate-400">종합 추천·검토 보류</span>
                        </div>
                        <p className="mt-1 text-xs text-slate-400">실행·비용 평가 방식 {sanitizePrimaryUserText(candidate.executionModelLabelKo ?? "실행·비용 평가 방식 확인 불가")}</p>
                        <ResearchCandidateEvidenceLink href={buildResearchCandidateEvidenceHref(jobId, candidate.reviewToken)} rank={candidate.rank} />
                        {candidate.reviewBlockersKo?.length ? (
                          <p className="mt-1 text-xs text-amber-100/80">보류 사유: {candidate.reviewBlockersKo.map(sanitizePrimaryUserText).join(" · ")}</p>
                        ) : null}
                        <div className="mt-2 grid gap-2 @md/agent-report:grid-cols-2">
                          {(candidate.marketResults ?? []).map((result, index) => (
                            <article key={`${result.symbol}:${result.windowNumber}:${index}`} className="rounded-md border border-slate-700/60 bg-slate-900/70 p-2 text-xs">
                              <h5 className="font-semibold text-slate-200">
                                {sanitizePrimaryUserText(result.symbol)} · {sanitizePrimaryUserText(result.windowLabel || `평가 구간 ${result.windowNumber}`)}
                                {result.requiredForPass === true ? " · 통과 필수" : result.requiredForPass === false ? " · 참고 구간" : " · 필수 여부 확인 불가"}
                              </h5>
                              {result.requestedFromUtc && result.requestedToUtc ? (
                                <p className="mt-1 text-slate-400">요청 기간 {formatResearchUtcRange(result.requestedFromUtc, result.requestedToUtc)}</p>
                              ) : null}
                              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-slate-300">
                                <div><dt className="text-slate-500">수익률</dt><dd className="tabular-nums">{reportPercent(result.totalReturn)}</dd></div>
                                <div><dt className="text-slate-500">MDD</dt><dd className="tabular-nums">{reportPercent(result.mdd)}</dd></div>
                                <div><dt className="text-slate-500">거래 수</dt><dd className="tabular-nums">{result.tradeCount ?? "확인 불가"}</dd></div>
                                <div><dt className="text-slate-500">승률</dt><dd className="tabular-nums">{reportPercent(result.winRate)}</dd></div>
                                <div><dt className="text-slate-500">수익계수</dt><dd className="tabular-nums">{reportFixed(result.profitFactor)}</dd></div>
                                <div><dt className="text-slate-500">저장 거래비용</dt><dd className="tabular-nums">{result.totalCost == null ? "확인 불가" : reportFixed(result.totalCost)}</dd></div>
                              </dl>
                            </article>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : report.candidates.length > 1 ? (
                <section
                  className="space-y-2"
                  aria-label="탐색 후보 지표 비교"
                  data-testid="agent-research-candidate-comparison"
                >
                  <div>
                    <h4 className="font-semibold text-slate-200">탐색 후보 지표 비교</h4>
                    <p className="text-[11px] leading-relaxed text-slate-400">
                      저장된 후보별 결과를 나란히 보여줍니다. 비용 스트레스와 파라미터 민감도는 탐색 내부 평가이며 독립 검증이 아닙니다. 탐색 순위는 최종 추천이나 우승 판정을 뜻하지 않습니다.
                    </p>
                    <p className="text-[11px] leading-relaxed text-amber-100/80" data-testid="agent-research-execution-model-comparison-caveat">
                      실행·비용 평가 방식이 다른 후보의 지표는 직접 비교할 수 없습니다. 후보별 평가 방식을 확인하세요.
                    </p>
                  </div>
                  <div
                    role="region"
                    aria-label="후보별 저장 지표 비교 표"
                    tabIndex={0}
                    className="overflow-x-auto rounded-lg border border-slate-700/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                  >
                    <table className="min-w-[42rem] w-full border-collapse text-left text-xs">
                      <caption className="sr-only">탐색 결과에 저장된 후보별 지표</caption>
                      <thead className="bg-slate-950/70 text-slate-300">
                        <tr>
                          <th scope="col" className="sticky left-0 bg-slate-950 px-3 py-2">지표</th>
                          {report.candidates.map((candidate) => (
                            <th
                              key={`${candidate.rank}:${candidate.name}:${candidate.symbol}:${candidate.timeframe}`}
                              scope="col"
                              className="min-w-40 px-3 py-2 align-top"
                            >
                              <span className="block font-semibold">후보 {candidate.rank} · {sanitizePrimaryUserText(candidate.name)}</span>
                              <span className="mt-1 block font-normal text-slate-400">
                                {sanitizePrimaryUserText(candidate.symbols?.join(", ") || candidate.symbol)} · {sanitizePrimaryUserText(candidate.timeframe)}
                              </span>
                              {!report.isDemoFixture ? (
                                <CandidateBacktestFollowUp
                                  rank={candidate.rank}
                                  searchGatePassed={candidate.searchGatePassed}
                                  statusKo={candidate.statusKo}
                                  validationAvailable={canRequestHeldOutValidation(report, candidate.rank)}
                                  validationResume={isHeldOutValidationResumable(report)}
                                  onFollowUp={onFollowUp}
                                />
                              ) : null}
                              <ResearchCandidateEvidenceLink href={buildResearchCandidateEvidenceHref(jobId, candidate.reviewToken)} rank={candidate.rank} />
                              {!report.isDemoFixture ? (
                                <>
                                  <CandidatePaperFollowUp
                                    rank={candidate.rank}
                                    available={candidate.paperPreparationAvailable === true}
                                    statusKo={candidate.paperPreparationStatusKo}
                                    reasonKo={candidate.paperPreparationReasonKo}
                                    showStatus={false}
                                    onFollowUp={onFollowUp}
                                  />
                                  <ResearchCandidateReviewAction rank={candidate.rank} reviewToken={candidate.reviewToken} />
                                </>
                              ) : null}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800 text-slate-300">
                        {([
                          ["탐색 상태", (candidate: typeof report.candidates[number]) => sanitizePrimaryUserText(candidate.statusKo)],
                          ["실행·비용 평가 방식", (candidate: typeof report.candidates[number]) => sanitizePrimaryUserText(candidate.executionModelLabelKo ?? "실행·비용 평가 방식 확인 불가")],
                          ["탐색 영역", (candidate: typeof report.candidates[number]) => sanitizePrimaryUserText(candidate.searchSpaceLabelKo ?? "탐색 영역 미기록")],
                          ["사용자 검토 상태", (candidate: typeof report.candidates[number]) => sanitizePrimaryUserText(candidate.reviewEligibilityKo ?? "정책 증거 확인 불가")],
                          ["보고서 검토 목록", (candidate: typeof report.candidates[number]) => sanitizePrimaryUserText(candidate.recommendationSelectionKo ?? "기존 보고서에는 목록 상태가 저장되지 않았습니다.")],
                          ["Paper 준비 상태", (candidate: typeof report.candidates[number]) => [
                            sanitizePrimaryUserText(candidate.paperPreparationStatusKo ?? "확인 불가"),
                            candidate.paperPreparationReasonKo ? sanitizePrimaryUserText(candidate.paperPreparationReasonKo) : null,
                          ].filter(Boolean).join(" · ")],
                          ["검토 보류 사유", (candidate: typeof report.candidates[number]) => candidate.reviewBlockersKo?.length
                            ? candidate.reviewBlockersKo.map(sanitizePrimaryUserText).join(" · ")
                            : "추가 보류 사유 없음"],
                          ["탐색 비용 스트레스", (candidate: typeof report.candidates[number]) => searchCheckLabel(candidate.searchChecks?.costStress)],
                          ["비용 스트레스 시나리오 근거", (candidate: typeof report.candidates[number]) => costStressEvidenceLabel(candidate.costStressEvidence)],
                          ["탐색 파라미터 민감도", (candidate: typeof report.candidates[number]) => searchCheckLabel(candidate.searchChecks?.parameterJitter)],
                          ["탐색 파라미터 민감도 근거", (candidate: typeof report.candidates[number]) => parameterSensitivityEvidenceLabel(candidate.parameterSensitivityEvidence)],
                          ["후보 수익률", (candidate: typeof report.candidates[number]) => reportPercent(candidate.metrics.totalReturn)],
                          ["후보 MDD", (candidate: typeof report.candidates[number]) => reportPercent(candidate.metrics.mdd)],
                          ["거래 수", (candidate: typeof report.candidates[number]) => candidate.metrics.tradeCount ?? "확인 불가"],
                          ["승률", (candidate: typeof report.candidates[number]) => reportPercent(candidate.metrics.winRate)],
                          ["수익계수", (candidate: typeof report.candidates[number]) => reportFixed(candidate.metrics.profitFactor)],
                        ] as const).map(([label, valueFor]) => (
                          <tr key={label}>
                            <th scope="row" className="sticky left-0 bg-slate-950 px-3 py-2 font-medium text-slate-400">{label}</th>
                            {report.candidates.map((candidate) => (
                              <td key={`${candidate.rank}:${candidate.name}:${label}`} className="px-3 py-2 tabular-nums">
                                {valueFor(candidate)}{label === "거래 수" && typeof candidate.metrics.tradeCount === "number" ? "회" : ""}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : report.candidates.length === 1 ? (
                <ul className="space-y-2">
                  {report.candidates.map((candidate) => (
                    <li key={`${candidate.rank}:${candidate.name}:${candidate.symbol}:${candidate.timeframe}`} className="rounded-lg bg-slate-950/50 p-2">
                      <div className="flex flex-wrap justify-between gap-1">
                        <span className="font-medium text-slate-200">후보 {candidate.rank} · {sanitizePrimaryUserText(candidate.name)} · {sanitizePrimaryUserText(candidate.symbols?.join(", ") || candidate.symbol)} · {sanitizePrimaryUserText(candidate.timeframe)}</span>
                        <span className="text-slate-400">{sanitizePrimaryUserText(candidate.statusKo)}</span>
                      </div>
                      <p className="mt-1 text-slate-400">
                        탐색 영역 {sanitizePrimaryUserText(candidate.searchSpaceLabelKo ?? "미기록")}
                      </p>
                      <p className="mt-1 text-slate-400">
                        실행·비용 평가 방식 {sanitizePrimaryUserText(candidate.executionModelLabelKo ?? "실행·비용 평가 방식 확인 불가")}
                      </p>
                      <p className="mt-1 text-slate-400">
                        사용자 검토 {sanitizePrimaryUserText(candidate.reviewEligibilityKo ?? "정책 증거 확인 불가")}
                        {" · 보고서 검토 목록 "}{sanitizePrimaryUserText(candidate.recommendationSelectionKo ?? "기존 보고서에는 목록 상태가 저장되지 않았습니다.")}
                        {candidate.reviewBlockersKo?.length ? ` · 보류: ${candidate.reviewBlockersKo.map(sanitizePrimaryUserText).join(" · ")}` : ""}
                        {" · "}
                        후보 수익률 {reportPercent(candidate.metrics.totalReturn)}
                        {" · "}후보 MDD {reportPercent(candidate.metrics.mdd)}
                        {" · "}탐색 비용 스트레스 {searchCheckLabel(candidate.searchChecks?.costStress)}
                        {" · "}비용 스트레스 근거 {costStressEvidenceLabel(candidate.costStressEvidence)}
                        {" · "}탐색 파라미터 민감도 {searchCheckLabel(candidate.searchChecks?.parameterJitter)}
                        {" · "}민감도 근거 {parameterSensitivityEvidenceLabel(candidate.parameterSensitivityEvidence)}
                        {" · "}거래 {candidate.metrics.tradeCount ?? "확인 불가"}회
                        {" · "}승률 {reportPercent(candidate.metrics.winRate)}
                        {" · "}수익계수 {reportFixed(candidate.metrics.profitFactor)}
                      </p>
                      <ResearchCandidateEvidenceLink href={buildResearchCandidateEvidenceHref(jobId, candidate.reviewToken)} rank={candidate.rank} />
                      {!report.isDemoFixture ? (
                        <>
                          <ResearchCandidateReviewAction rank={candidate.rank} reviewToken={candidate.reviewToken} />
                          <CandidateBacktestFollowUp
                            rank={candidate.rank}
                            statusKo={candidate.statusKo}
                            validationAvailable={canRequestHeldOutValidation(report, candidate.rank)}
                            validationResume={isHeldOutValidationResumable(report)}
                            onFollowUp={onFollowUp}
                          />
                          <CandidatePaperFollowUp
                            rank={candidate.rank}
                            available={candidate.paperPreparationAvailable === true}
                            statusKo={candidate.paperPreparationStatusKo}
                            reasonKo={candidate.paperPreparationReasonKo}
                            onFollowUp={onFollowUp}
                          />
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-slate-400">상세 검토 후보가 없습니다.</p>}
              {report.linkedBacktests?.length ? (
                <section
                  className="space-y-2 rounded-lg border border-sky-500/20 bg-sky-950/15 p-2"
                  aria-label="저장 백테스트 교차 검증"
                  data-testid="agent-research-report-backtests"
                >
                  <div>
                    <h4 className="font-semibold text-slate-200">저장 백테스트 교차 검증</h4>
                    <p className="text-[11px] leading-relaxed text-slate-400">
                      같은 후보 전략으로 저장된 실행입니다. 실제 실행 종목·시간 단위·캔들 기간을 표시합니다. 별도 미사용 표본 검증이나 추천·Paper 승인 자격을 뜻하지 않습니다.
                    </p>
                  </div>
                  <ul className="space-y-2">
                    {report.linkedBacktests.map((backtest, linkedBacktestIndex) => {
                      const symbols = backtest.symbols.length
                        ? backtest.symbols.join(" · ")
                        : "종목 확인 불가";
                      const candleRange = backtest.actualFirstCandleTime && backtest.actualLastCandleTime
                        ? `${backtest.actualFirstCandleTime.slice(0, 10)} ~ ${backtest.actualLastCandleTime.slice(0, 10)}`
                        : "실제 캔들 기간 확인 불가";
                      const requestedRange = backtest.requestedFromUtc && backtest.requestedToUtc
                        ? `${backtest.requestedFromUtc.slice(0, 10)} ~ ${backtest.requestedToUtc.slice(0, 10)}`
                        : "탐색 요청 기간 확인 불가";
                      return (
                      <li
                        key={backtest.backtestRunId ?? `${backtest.candidateName}:${symbols}:${backtest.timeframe}:${backtest.createdAt}`}
                        className="rounded-md bg-slate-950/45 p-2"
                      >
                        <div className="flex flex-wrap justify-between gap-1">
                          <span className="font-medium text-slate-200">
                            {sanitizePrimaryUserText(backtest.candidateName)} · 실행 {sanitizePrimaryUserText(symbols)} · {sanitizePrimaryUserText(backtest.timeframe || "시간 단위 확인 불가")}
                          </span>
                          <span className="text-slate-400">
                            {sanitizePrimaryUserText(backtest.statusKo)} · {sanitizePrimaryUserText(backtest.dataSourceLabel)} · 저장 {backtest.createdAt.slice(0, 10)} · 캔들 {sanitizePrimaryUserText(candleRange)}
                          </span>
                          {backtest.backtestRunId?.trim() ? (
                            <Link
                              href={`/backtest?runId=${encodeURIComponent(backtest.backtestRunId)}`}
                              aria-label={`${sanitizePrimaryUserText(backtest.candidateName)} 저장 백테스트 결과 열기`}
                              data-testid={`agent-research-linked-backtest-open-${linkedBacktestIndex}`}
                              className="inline-flex min-h-8 items-center rounded-md px-2 text-xs font-medium text-sky-200 hover:bg-sky-900/40 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                            >
                              실행 결과 열기
                            </Link>
                          ) : null}
                        </div>
                        <dl className="mt-2 grid grid-cols-2 gap-1 text-slate-400 @lg/agent-report:grid-cols-3">
                          {[
                            ["백테스트 수익률", reportPercent(backtest.totalReturn)],
                            ["백테스트 MDD", reportPercent(backtest.mdd)],
                            ["거래", `${backtest.tradeCount ?? "확인 불가"}회`],
                            ["수익계수", reportFixed(backtest.profitFactor)],
                            ["총 비용", backtest.totalCostUsdt == null ? "확인 불가" : `${reportFixed(backtest.totalCostUsdt)} USDT`],
                            ["수수료 · 슬리피지", `${reportPercent(backtest.feeRate)} · ${reportPercent(backtest.slippageRate)}`],
                          ].map(([label, value]) => (
                            <div key={label} className="rounded bg-slate-900/60 px-2 py-1">
                              <dt className="text-[10px] text-slate-400">{label}</dt>
                              <dd className="mt-0.5 text-slate-200">{value}</dd>
                            </div>
                          ))}
                        </dl>
                        {backtest.paperPreparationReasonKo ? (
                          <p
                            className="mt-2 text-[11px] leading-relaxed text-amber-200"
                            role="status"
                            data-testid={`agent-research-linked-backtest-paper-block-${linkedBacktestIndex}`}
                          >
                            {sanitizePrimaryUserText(backtest.paperPreparationReasonKo)}
                          </p>
                        ) : null}
                        {backtest.paperPreparationSelectionRequired ? (
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/60 pt-2">
                            <p className="text-[10px] text-slate-400">탐색 요청 구간 {sanitizePrimaryUserText(requestedRange)}</p>
                            {backtest.paperPreparationSelectable && Number.isSafeInteger(backtest.candidateRank) &&
                            backtest.candidateRank > 0 && backtest.backtestRunId && onFollowUp ? (
                              <button
                                type="button"
                                onClick={() => onFollowUp(
                                  `후보 ${backtest.candidateRank} 모의매매 계획 준비해줘`,
                                  { selectedBacktestRunId: backtest.backtestRunId },
                                )}
                                aria-label={`검토 후보 ${backtest.candidateRank}의 선택한 저장 백테스트로 Paper 준비 계획 확인`}
                                data-testid={`agent-candidate-paper-run-followup-${backtest.candidateRank}-${linkedBacktestIndex}`}
                                className="min-h-8 rounded-md border border-emerald-500/30 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition-colors hover:border-emerald-400/60 hover:bg-emerald-950/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400"
                              >
                                이 실행으로 Paper 준비 검토
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}
            </section>
            </div>
            <div className={isWorkspace && activeTab !== "validation" && activeTab !== "all" ? "rx-report-tab-hidden" : "space-y-4"}>
            {report.searchGateCriteria?.length ? (
              <section className="space-y-2" aria-label="탐색 통과 기준" data-testid="agent-research-search-gate-criteria">
                <div>
                  <h4 className="font-semibold text-slate-200">탐색 통과 기준</h4>
                  <p className="text-slate-400">저장된 실행 설정 기준이며, 독립 검증이나 최종 추천 기준을 뜻하지 않습니다.</p>
                </div>
                <ul className="grid gap-1 @md/agent-report:grid-cols-2">
                  {report.searchGateCriteria.map((criterion) => {
                    const value = criterion.format === "percent"
                      ? reportPercent(criterion.value)
                      : criterion.format === "drawdown"
                        ? reportPercent(Math.abs(criterion.value))
                        : criterion.format === "count"
                          ? String(criterion.value)
                          : reportFixed(criterion.value);
                    return (
                      <li key={criterion.labelKo} className="flex justify-between gap-2 rounded bg-slate-950/40 px-2 py-1.5 text-slate-400">
                        <span>{sanitizePrimaryUserText(criterion.labelKo)}</span>
                        <span className="shrink-0 text-slate-200">{value}</span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            <section className="space-y-2" aria-label="검증 결과">
              <h4 className="font-semibold text-slate-200">검증 결과 · {sanitizePrimaryUserText(report.validation.statusKo)}</h4>
              <p
                className="text-xs leading-relaxed text-slate-400"
                data-testid="agent-research-validation-caveat"
              >
                검증 상태와 사용자 검토 후보 자격은 별도 기준입니다. 검토 정책 통과는 사전 기준과 필수 증거 충족을 뜻하며, 통계적 신뢰도·수익 보장·Paper/Live 실행 권한을 보증하지 않습니다.
              </p>
              <ul className="grid gap-1 @md/agent-report:grid-cols-2">
                {report.validation.checks.map((check) => (
                  <li key={check.labelKo} className="flex justify-between gap-2 rounded bg-slate-950/40 px-2 py-1.5 text-slate-400">
                    <span>{sanitizePrimaryUserText(check.labelKo)}</span>
                    <span className="shrink-0 text-slate-300">{sanitizePrimaryUserText(check.statusKo)}</span>
                  </li>
                ))}
              </ul>
              {report.validation.missingEvidenceKo.length ? (
                <section
                  className="space-y-1 rounded-lg border border-amber-400/20 bg-amber-950/10 p-2"
                  aria-label="추가로 필요한 근거"
                  data-testid="agent-research-missing-evidence"
                >
                  <h5 className="font-medium text-amber-100">추가로 필요한 근거</h5>
                  <ul className="list-inside list-disc space-y-1 text-amber-200/80">
                    {report.validation.missingEvidenceKo.map((item) => <li key={item}>{sanitizePrimaryUserText(item)}</li>)}
                  </ul>
                </section>
              ) : null}
              {report.validation.overfittingDiagnostic ? (
                <section
                  className="space-y-1 rounded-lg border border-slate-700/70 bg-slate-950/40 p-2"
                  aria-label="과적합 진단"
                  data-testid="agent-research-overfitting-diagnostic"
                >
                  <h5 className="font-medium text-slate-200">과적합 진단 · {report.validation.overfittingDiagnostic.status === "available" ? report.validation.overfittingDiagnostic.methodLabelKo : "CSCV"}</h5>
                  {report.validation.overfittingDiagnostic.status === "available" ? (
                    <>
                      <p className="text-sm text-slate-200">
                        PBO 지표 {reportPercent(report.validation.overfittingDiagnostic.pbo)}
                        {typeof report.validation.overfittingDiagnostic.belowMedianSplitWeight === "number" ? (
                          <span className="ml-2 text-xs text-slate-400">
                            중앙값 미만 기대 가중치 {report.validation.overfittingDiagnostic.belowMedianSplitWeight}/{report.validation.overfittingDiagnostic.splitCount}
                          </span>
                        ) : typeof report.validation.overfittingDiagnostic.belowMedianSplitCount === "number" ? (
                          <span className="ml-2 text-xs text-amber-300">
                            중앙값 미만 분할 {report.validation.overfittingDiagnostic.belowMedianSplitCount}/{report.validation.overfittingDiagnostic.splitCount} · 이전 동률 처리
                          </span>
                        ) : null}
                      </p>
                      {isWorkspace && typeof report.validation.overfittingDiagnostic.pbo === "number" ? (
                        <div className="rx-mini-bar my-1.5">
                          <i
                            style={{
                              width: `${Math.min(100, Math.max(0, Math.round(report.validation.overfittingDiagnostic.pbo * 100)))}%`,
                              background: report.validation.overfittingDiagnostic.pbo > 0.5 ? "var(--rx-warn)" : "var(--rx-brand)",
                            }}
                          />
                        </div>
                      ) : null}
                      <p className="text-xs text-slate-400">
                        고유 후보 {report.validation.overfittingDiagnostic.candidateCount}개 · 동일 길이 시계열 구간 {report.validation.overfittingDiagnostic.partitionCount}개 · 평가 분할 {report.validation.overfittingDiagnostic.splitCount}개
                      </p>
                      <p className="text-xs text-slate-400">{sanitizePrimaryUserText(report.validation.overfittingDiagnostic.interpretationKo)}</p>
                    </>
                  ) : (
                    <p className="text-xs text-slate-400">CSCV/PBO 진단을 사용할 수 없습니다. {sanitizePrimaryUserText(report.validation.overfittingDiagnostic.explanationKo)}</p>
                  )}
                  <p className="text-xs text-slate-500">
                    과거 표본 분할 진단이며, 미래 성과·통계적 신뢰도·사용자 검토 자격을 보증하지 않습니다. 독립 검증 및 워크포워드 결과를 대체하지 않습니다.
                  </p>
                </section>
              ) : null}
              {report.validation.marketRegimeEvidence?.candidates?.length ? (
                <section className="space-y-2 rounded-lg border border-slate-700/70 bg-slate-950/40 p-2" aria-label="시장 국면별 거래 결과" data-testid="agent-research-market-regime-evidence">
                  <h5 className="font-medium text-slate-200">진입 시점 기준 시장 국면</h5>
                  <p className="text-xs text-slate-400">
                    {sanitizePrimaryUserText(report.validation.marketRegimeEvidence.sampleRuleKo)} 기준의 설명용 집계입니다. 저장 자료 무결성 확인은 표본 충분성이나 화면 기준 통과를 뜻하지 않으며, 표본 충족도 통계적 신뢰도·전략 안정성·추천 자격을 보증하지 않습니다.
                  </p>
                  {report.validation.marketRegimeEvidence.candidates.map((candidate) => (
                    <div key={`${candidate.name}:${candidate.symbol}:${candidate.timeframe}`} className="space-y-1 border-t border-slate-800 pt-2">
                      <p className="text-sm text-slate-300">
                        {sanitizePrimaryUserText(candidate.name)} · {sanitizePrimaryUserText(candidate.symbols?.join(", ") || candidate.symbol)} · {sanitizePrimaryUserText(candidate.timeframe)} · {candidate.evidenceStatus === "verified" ? "저장 자료 무결성 확인" : `전체 저장 자료 확인 불가 · ${candidate.verifiedWindowCount}/${candidate.expectedWindowCount ?? "?"}개 설정 창 개별 확인`}
                      </p>
                      {candidate.windows.map((window) => (
                        <div key={`${window.symbol}:${window.windowId}`} className="space-y-1 pl-2 text-xs text-slate-400">
                          <p>{sanitizePrimaryUserText(window.symbol)} · 창 {sanitizePrimaryUserText(window.windowId)} · 분류 {window.classifiedTradeCount}/{window.tradeCount}회 · 분류 불가 {window.unclassifiedTradeCount}회</p>
                          {window.regimes.map((regime) => (
                            <p key={regime.key} className="pl-2">
                              {regime.trend === "up" ? "상승" : regime.trend === "down" ? "하락" : "횡보"} · {regime.volatility === "high" ? "고변동" : "일반 변동"} · 거래 {regime.tradeCount}회 · 진입 월 {regime.entryMonthCount}개월 · 실현 손익 {regime.netPnlUsdt >= 0 ? "+" : ""}{reportFixed(regime.netPnlUsdt)} USDT
                            </p>
                          ))}
                        </div>
                      ))}
                    </div>
                  ))}
                </section>
              ) : null}
              {report.validation.riskConcentrationEvidence?.candidates?.length ? (
                <section className="space-y-2 rounded-lg border border-slate-700/70 bg-slate-950/40 p-2" aria-label="월별 손익 집중도" data-testid="agent-research-risk-concentration-evidence">
                  <h5 className="font-medium text-slate-200">월별 손익 집중도</h5>
                  <p className="text-xs text-slate-400">
                    {sanitizePrimaryUserText(report.validation.riskConcentrationEvidence.ruleKo)} 실제 백테스트가 집계한 월별 순손익을 사용합니다. 저장 자료 무결성 확인은 표본 충분성이나 화면 기준 통과를 뜻하지 않습니다.
                  </p>
                  {report.validation.riskConcentrationEvidence.candidates.map((candidate) => (
                    <div key={`${candidate.name}:${candidate.symbol}:${candidate.timeframe}`} className="space-y-1 border-t border-slate-800 pt-2">
                      <p className="text-sm text-slate-300">
                        {sanitizePrimaryUserText(candidate.name)} · {sanitizePrimaryUserText(candidate.symbols?.join(", ") || candidate.symbol)} · {sanitizePrimaryUserText(candidate.timeframe)} · {candidate.evidenceStatus === "verified" ? "저장 자료 무결성 확인" : `전체 저장 자료 확인 불가 · ${candidate.verifiedWindowCount}/${candidate.expectedWindowCount ?? "?"}개 설정 창 개별 확인`}
                      </p>
                      {candidate.windows.map((window) => (
                        <p key={`${window.symbol}:${window.windowId}`} className="pl-2 text-xs text-slate-400">
                          {sanitizePrimaryUserText(window.symbol)} · 창 {sanitizePrimaryUserText(window.windowId)} · 활성 월 {window.activeMonthCount} · 양수 월 {window.positiveMonthCount} · 양수 월 손익 중 최대 월 비중 {reportPercent(window.largestPositiveMonthShare)} · {window.status === "concentrated" ? "집중 신호" : window.status === "within_screen" ? "화면 기준 이내" : "표본 부족"}
                        </p>
                      ))}
                    </div>
                  ))}
                </section>
              ) : null}
              <p className="text-slate-300">독립 구간: {sanitizePrimaryUserText(report.heldOutValidation.statusKo)} · 확보 창 {report.heldOutValidation.capturedWindowCount}개
                {report.heldOutValidation.sampleSufficient === null ? "" : report.heldOutValidation.sampleSufficient ? " · 최소 표본 충족" : " · 최소 표본 미충족"}
              </p>
              {report.heldOutValidation.candidate ? (
                <p className="text-slate-400" data-testid="agent-research-report-heldout-candidate">
                  독립 검증 대상: {sanitizePrimaryUserText(report.heldOutValidation.candidate.name)} · {sanitizePrimaryUserText(report.heldOutValidation.candidate.symbol)} · {sanitizePrimaryUserText(report.heldOutValidation.candidate.timeframe)} · 탐색 영역 {sanitizePrimaryUserText(report.heldOutValidation.candidate.searchSpaceLabelKo ?? "미기록")}
                </p>
              ) : null}
              {report.heldOutValidation.candidate && report.heldOutValidation.capturedWindowCount > 0 ? (
                <p
                  className="text-xs leading-relaxed text-slate-400"
                  data-testid="agent-research-report-heldout-point-in-time"
                >
                  이 기록은 해당 Search가 끝난 뒤 고정한 후보의 해당 구간 평가입니다. 같은 날짜를 이후 Search 학습에 사용해도 그 Search 후보의 독립 검증 근거로 이어지지 않습니다.
                </p>
              ) : null}
              {report.heldOutValidation.candidate ? (
                <div className="space-y-1 text-slate-400" data-testid="agent-research-report-heldout-policy">
                  <p>
                    미사용 구간 표본 기준: {report.heldOutValidation.minimumTradesPerSymbol == null
                      ? "종목당 최소 거래 수 확인 불가"
                      : report.heldOutValidation.minimumTradesPerSymbol <= 0
                        ? "저장된 탐색에는 최소 거래 표본 기준이 설정되지 않음 (0회)"
                        : `종목당 최소 거래 ${report.heldOutValidation.minimumTradesPerSymbol}회`} · {report.heldOutValidation.sampleSufficient === null
                      ? "표본 판정 불가"
                      : report.heldOutValidation.sampleSufficient ? "충족" : "미충족"}
                  </p>
                  <p>
                    저장된 탐색 통과 기준 재검사: {report.heldOutValidation.riskCriteriaPassed === null
                      ? "검증 불가"
                      : report.heldOutValidation.riskCriteriaPassed ? "통과" : "미통과"} · 독립 구간 결과일 뿐 추천이나 승인 자격은 아닙니다.
                  </p>
                </div>
              ) : null}
              {(report.heldOutValidation.failedCriteriaKo ?? []).length ? (
                <ul className="space-y-1 text-amber-200" data-testid="agent-research-report-heldout-failures" aria-label="독립 검증 미통과 기준">
                  {(report.heldOutValidation.failedCriteriaKo ?? []).map((failure, index) => (
                    <li key={`${index}:${failure}`}>{sanitizePrimaryUserText(failure)}</li>
                  ))}
                </ul>
              ) : null}
              {report.heldOutValidation.evaluatedWindows.length ? (
                <ul className="space-y-1 text-slate-400">
                  {report.heldOutValidation.evaluatedWindows.map((window) => (
                    <li key={`${window.windowId}:${window.symbol}`}>
                      {sanitizePrimaryUserText(window.windowLabel)} · {sanitizePrimaryUserText(window.symbol)} · 수익률 {reportPercent(window.totalReturn)} · MDD {reportPercent(window.mdd)} · {report.heldOutValidation.minimumTradesPerSymbol == null
                        ? `거래 ${window.tradeCount}회 · 최소 거래 기준 확인 불가`
                        : report.heldOutValidation.minimumTradesPerSymbol <= 0
                          ? `거래 ${window.tradeCount}회 · 최소 거래 기준 미설정`
                          : `거래 표본 ${window.tradeCount}/${report.heldOutValidation.minimumTradesPerSymbol}회 · 기준 ${window.tradeCount >= report.heldOutValidation.minimumTradesPerSymbol ? "충족" : "미충족"}`}
                    </li>
                  ))}
                </ul>
              ) : null}
              {report.heldOutCandidateSetValidation ? (
                <section
                  className="space-y-2 rounded-lg border border-sky-700/40 bg-sky-950/15 p-2"
                  aria-label="고정 후보 묶음 독립 비교"
                  data-testid="agent-research-report-candidate-set-validation"
                >
                  <h5 className="font-medium text-slate-200">고정 후보 묶음 독립 비교</h5>
                  {report.heldOutCandidateSetValidation.status !== "unavailable" ? (
                    <p className="text-xs text-slate-400">{sanitizePrimaryUserText(report.heldOutCandidateSetValidation.explanationKo)}</p>
                  ) : null}
                  {report.heldOutCandidateSetValidation.status === "unavailable" ? (
                    <p className="text-xs text-amber-200">{sanitizePrimaryUserText(report.heldOutCandidateSetValidation.explanationKo)}</p>
                  ) : report.heldOutCandidateSetValidation.candidates.length ? (
                    <ul className="space-y-2" data-testid="agent-research-report-candidate-set-members">
                      {report.heldOutCandidateSetValidation.candidates.map((candidate) => (
                        <li key={`${candidate.rank}:${candidate.name}`} className="space-y-1 border-t border-slate-800 pt-2">
                          <p className="text-sm text-slate-200">
                            후보 {candidate.rank} · {sanitizePrimaryUserText(candidate.name)} · {
                              candidate.status === "evaluated" ? "표본 기준 충족" :
                                candidate.status === "insufficient_evidence" ? "표본 근거 부족" : "평가 대기"
                            } · 표본 {candidate.sampleSufficient === null ? "미확인" : candidate.sampleSufficient ? "충족" : "미충족"}
                          </p>
                          {candidate.evaluatedWindows.length ? candidate.evaluatedWindows.map((window) => (
                            <p key={`${candidate.rank}:${window.windowLabel}:${window.symbol}`} className="pl-2 text-xs text-slate-400">
                              {sanitizePrimaryUserText(window.windowLabel)} · {sanitizePrimaryUserText(window.symbol)} · 수익률 {reportPercent(window.totalReturn)} · MDD {reportPercent(window.mdd)} · 거래 {window.tradeCount}회 · 수익계수 {reportFixed(window.profitFactor)}
                            </p>
                          )) : <p className="pl-2 text-xs text-slate-400">아직 저장된 평가 지표가 없습니다.</p>}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-xs text-slate-400">표시할 후보별 기록이 없습니다.</p>}
                  <p className="text-xs font-medium text-amber-200">후보별 비교 결과이며 승자 선정, 추천, Paper/Live 승인으로 이어지지 않습니다.</p>
                </section>
              ) : null}
              {report.walkForward ? (
                <div className="rounded-lg bg-slate-950/40 p-2">
                  <p className="text-slate-300">워크포워드: {sanitizePrimaryUserText(report.walkForward.statusKo)} · {report.walkForward.foldCount}개 구간</p>
                  <p className="text-[11px] text-slate-400">
                    각 구간은 기준 호환 그룹에서 후보를 다시 선택합니다. {sanitizePrimaryUserText(report.walkForward.candidateParameterConsistencyKo)} 파라미터 구성이 같아도 해당 전략의 미래 성과를 보장하지는 않습니다.
                  </p>
                  <ul className="mt-1 space-y-1 text-slate-400">
                    {report.walkForward.folds.map((fold) => (
                      <li key={fold.foldNumber}>
                        구간 {fold.foldNumber}: 학습 {formatResearchUtcRange(fold.trainingFromUtc, fold.trainingToUtc)} · 검증 {formatResearchUtcRange(fold.testFromUtc, fold.testToUtc)} · {sanitizePrimaryUserText(fold.statusKo)} · 표본 {fold.sampleSufficient === null ? "미확인" : fold.sampleSufficient ? "충족" : "미충족"} · 위험 기준 {fold.riskCriteriaPassed === null ? "미확인" : fold.riskCriteriaPassed ? "통과" : "미통과"} · 예약 구간 증거 {fold.holdoutEvidenceCaptured ? "확인" : "없음"}
                        {fold.candidate ? (
                          <span className="block pl-2 text-sky-200/80" data-testid={`agent-research-walkforward-candidate-${fold.foldNumber}`}>
                            검증 연결 후보: {sanitizePrimaryUserText(fold.candidate.name)} · {fold.candidate.symbols.map(sanitizePrimaryUserText).join(" · ")} · {sanitizePrimaryUserText(fold.candidate.timeframe)}
                          </span>
                        ) : fold.holdoutEvidenceCaptured ? (
                          <span className="block pl-2 text-amber-200/80">검증 증거는 확인됐지만 후보 이름 연결을 확인할 수 없습니다.</span>
                        ) : null}
                        {fold.verifiedResults?.map((result) => (
                          <span
                            key={`${fold.foldNumber}:${result.symbol}`}
                            className="block pl-2 text-slate-300"
                            data-testid={`agent-research-walkforward-result-${fold.foldNumber}-${result.symbol}`}
                          >
                            검증 구간 결과 {sanitizePrimaryUserText(result.symbol)}: 거래 {result.trades}회 · 수익률 {reportPercent(result.totalReturn)} · MDD {reportPercent(result.mdd)}{result.profitFactor === null ? "" : ` · 수익계수 ${reportFixed(result.profitFactor)}`}
                          </span>
                        ))}
                        {fold.searchGateSummary ? (
                          <span className="block pl-2 text-amber-200/80" data-testid={`agent-research-walkforward-search-gates-${fold.foldNumber}`}>
                            해당 탐색 게이트: {fold.searchGateSummary.gatePassedCount}/{fold.searchGateSummary.evaluatedCount}개 통과 · 미통과 {fold.searchGateSummary.rejectedCount}개
                            {fold.searchGateSummary.rejectionReasons.length > 0
                              ? ` · 주요 조건: ${fold.searchGateSummary.rejectionReasons.map((reason) => `${sanitizePrimaryUserText(reason.labelKo)} ${reason.count}개`).join(", ")}`
                              : " · 세부 미통과 조건을 확인할 수 없습니다."}
                            {fold.searchGateSummary.rejectedWithoutReasonCount > 0
                              ? ` · 사유 미기록 ${fold.searchGateSummary.rejectedWithoutReasonCount}개`
                              : ""}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-[11px] text-slate-400">
                    순차 확장형 워크포워드입니다. 다음 학습 구간에는 이전 검증 구간이 포함될 수 있으며, 전체 기간을 미사용 표본으로 보장하지 않습니다.
                  </p>
                </div>
              ) : null}
              {report.walkForwardReservation ? (
                <p className="text-slate-400" data-testid="agent-research-report-walkforward-reservation">
                  워크포워드 설정: {sanitizePrimaryUserText(report.walkForwardReservation.statusKo)} · {report.walkForwardReservation.foldCount}개 구간 · 구간별 기준: 종목당 거래 {report.walkForwardReservation.acceptance.minimumTradesPerSymbolPerFold}회 이상 · 최대 MDD {reportPercent(Math.abs(report.walkForwardReservation.acceptance.maximumDrawdown))} · 최대 실험 {report.walkForwardReservation.maxTotalExperiments}회 · 구간당 최대 {report.walkForwardReservation.maxRuntimeMsPerFold}ms · 추천 자격 아님
                </p>
              ) : null}
            </section>

            {report.costAssumptions ? (
              <section className="space-y-1" aria-label="비용 가정">
                <h4 className="font-semibold text-slate-200">비용 가정</h4>
                <p className="text-slate-400">
                  수수료 {reportPercent(report.costAssumptions.feeRate)} · 슬리피지 {reportPercent(report.costAssumptions.slippageRate)} · 펀딩 {report.costAssumptions.fundingApplied ? `${reportPercent(report.costAssumptions.fundingRate)} 적용` : "미적용"} · 스프레드 {report.costAssumptions.spreadApplied ? `${reportPercent(report.costAssumptions.spreadRate)} 적용` : "미적용"}
                </p>
              </section>
            ) : null}

            </div>
            <div className={isWorkspace && activeTab !== "provenance" && activeTab !== "all" ? "rx-report-tab-hidden" : "space-y-4"}>
            {report.providerModelUsage ? (
              <section className="space-y-1" aria-label="AI 모델 사용량" data-testid="agent-research-report-provider-usage">
                <h4 className="font-semibold text-slate-200">AI 모델 사용량</h4>
                {report.providerModelUsage.attributionStatus === "unavailable" ? (
                  <p className="text-amber-200">
                    사용량 원장을 읽을 수 없습니다. 실제 사용량과 비용을 확인할 수 없으므로 0으로 간주하지 마세요.
                  </p>
                ) : report.providerModelUsage.attributionStatus === "no_linked_requests" ? (
                  <p className="text-amber-200">
                    연결된 사용량 기록이 없습니다. 이는 사용량이나 비용이 0이라는 뜻이 아닙니다.
                  </p>
                ) : (
                  <>
                    <p className="text-slate-400">
                      연결된 요청 {report.providerModelUsage.requestCount}회 · {providerTokenCountLabel({
                        label: "입력",
                        tokenCount: report.providerModelUsage.inputTokens,
                        reportedRequestCount: report.providerModelUsage.inputTokenReportedCount,
                        requestCount: report.providerModelUsage.requestCount,
                      })} · {providerTokenCountLabel({
                        label: "출력",
                        tokenCount: report.providerModelUsage.outputTokens,
                        reportedRequestCount: report.providerModelUsage.outputTokenReportedCount,
                        requestCount: report.providerModelUsage.requestCount,
                      })}
                    </p>
                    {typeof report.providerModelUsage.cachedInputTokens === "number" ? (
                      <p className="text-slate-400" data-testid="agent-research-report-cached-input-usage">
                        공급자 보고 캐시 입력 {report.providerModelUsage.cachedInputTokens.toLocaleString("ko-KR")} 토큰
                        {typeof report.providerModelUsage.cachedInputTokenReportedCount === "number"
                          ? " · " + report.providerModelUsage.cachedInputTokenReportedCount + "/" + report.providerModelUsage.requestCount + "개 요청에서 확인"
                          : ""}
                        {" · 공개 단가표에 캐시 입력 요금이 있으면 추정액에 반영"}
                      </p>
                    ) : null}
                    {typeof report.providerModelUsage.usageReportedCount === "number"
                      && typeof report.providerModelUsage.usageUnavailableCount === "number" ? (
                        <p className="text-slate-400">
                          사용량 응답 확인 {report.providerModelUsage.usageReportedCount}/{report.providerModelUsage.requestCount}회
                          {report.providerModelUsage.usageUnavailableCount > 0
                            ? " · 토큰 합계는 확인된 요청만 포함하며 일부 요청 사용량은 알 수 없습니다."
                            : " · 모든 연결 요청에서 사용량이 확인되었습니다."}
                        </p>
                      ) : (
                        <p className="text-amber-200">
                          사용량 기록 범위가 저장되지 않아 토큰 합계의 완전성을 확인할 수 없습니다.
                        </p>
                      )}
                    <p className="text-slate-400">
                      표준 요금 기준 추정액 {report.providerModelUsage.estimatedCostUsd === null
                        ? "확인 불가"
                        : `$${report.providerModelUsage.estimatedCostUsd.toFixed(6)} USD`}
                      {report.providerModelUsage.estimatedCostStatus === "partial" ? " (일부 요청만 추정)" : ""}
                      {report.providerModelUsage.estimatedCostStatus === "unavailable" ? " (요금 정보 없음)" : ""}
                    </p>
                    <p className="text-slate-400">실제 청구액은 공급자 청구 내역에서 확인해야 합니다.</p>
                    {report.providerModelUsage.estimatedPricingAsOf ? (
                      <p className="text-slate-400">
                        요금 기준일 {sanitizePrimaryUserText(report.providerModelUsage.estimatedPricingAsOf)}
                        {report.providerModelUsage.estimatedPricingSources.map((source) => (
                          <a key={source} className="ml-2 text-sky-300 underline" href={source} target="_blank" rel="noreferrer">요금 출처</a>
                        ))}
                      </p>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            <p className="border-t border-slate-700/60 pt-2 text-sky-100">다음 단계: {sanitizePrimaryUserText(report.nextActionKo)}</p>
            </div>
          </div>
        </details>
      ) : null}
      {isWorkspace && modalCandidate ? (
        <div
          className="rx-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rx-candidate-modal-title"
          data-testid="agent-candidate-detail-modal"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setModalCandidateRank(null);
            }
          }}
        >
          <div className="rx-modal-surface">
            <div className="rx-modal-head">
              <h2 id="rx-candidate-modal-title">
                후보 #{modalCandidate.rank} · {sanitizePrimaryUserText(modalCandidate.name)}
              </h2>
              <button
                type="button"
                onClick={() => setModalCandidateRank(null)}
                className="min-h-9 rounded-md px-2.5 text-[13.5px] font-medium text-[#8cb8ff] hover:text-white"
              >
                닫기 (ESC)
              </button>
            </div>
            <p className="text-[13.5px] text-[#c8ced8]">
              {sanitizePrimaryUserText(modalCandidate.symbols?.join(", ") || modalCandidate.symbol)} · {sanitizePrimaryUserText(modalCandidate.timeframe)} · {sanitizePrimaryUserText(modalCandidate.searchSpaceLabelKo ?? "탐색 영역 미기록")} · {sanitizePrimaryUserText(modalCandidate.executionModelLabelKo ?? "실행·비용 평가 방식 확인 불가")}
            </p>
            <dl className="rx-metric-strip">
              <div className="rx-metric-col">
                <dt className="rx-metric-lbl">수익률</dt>
                <dd className={`rx-metric-val is-sm ${modalCandidate.metrics.totalReturn != null && modalCandidate.metrics.totalReturn < 0 ? "is-rose" : "is-mint"}`}>
                  {reportPercent(modalCandidate.metrics.totalReturn)}
                </dd>
              </div>
              <div className="rx-metric-col">
                <dt className="rx-metric-lbl">MDD</dt>
                <dd className="rx-metric-val is-sm">{reportPercent(modalCandidate.metrics.mdd)}</dd>
              </div>
              <div className="rx-metric-col">
                <dt className="rx-metric-lbl">거래 / 승률</dt>
                <dd className="rx-metric-val is-sm">
                  {modalCandidate.metrics.tradeCount ?? "확인 불가"}회 · {reportPercent(modalCandidate.metrics.winRate)}
                </dd>
              </div>
              <div className="rx-metric-col">
                <dt className="rx-metric-lbl">수익계수</dt>
                <dd className="rx-metric-val is-sm">{reportFixed(modalCandidate.metrics.profitFactor)}</dd>
              </div>
            </dl>
            <div className="space-y-2 text-[14px] leading-relaxed text-[#c8ced8]">
              <p><strong className="text-[#f1f3f7]">탐색 상태:</strong> {sanitizePrimaryUserText(modalCandidate.statusKo)}</p>
              <p><strong className="text-[#f1f3f7]">사용자 검토:</strong> {sanitizePrimaryUserText(modalCandidate.reviewEligibilityKo ?? "정책 증거 확인 불가")}</p>
              <p><strong className="text-[#f1f3f7]">비용 스트레스:</strong> {searchCheckLabel(modalCandidate.searchChecks?.costStress)} · {costStressEvidenceLabel(modalCandidate.costStressEvidence)}</p>
              <p><strong className="text-[#f1f3f7]">파라미터 민감도:</strong> {searchCheckLabel(modalCandidate.searchChecks?.parameterJitter)} · {parameterSensitivityEvidenceLabel(modalCandidate.parameterSensitivityEvidence)}</p>
              <p><strong className="text-[#f1f3f7]">Paper 준비 상태:</strong> {sanitizePrimaryUserText(modalCandidate.paperPreparationStatusKo ?? "확인 불가")}{modalCandidate.paperPreparationReasonKo ? ` · ${sanitizePrimaryUserText(modalCandidate.paperPreparationReasonKo)}` : ""}</p>
              {modalCandidate.reviewBlockersKo?.length ? (
                <p className="text-[#f4c978]"><strong className="text-[#f4c978]">보류 사유:</strong> {modalCandidate.reviewBlockersKo.map(sanitizePrimaryUserText).join(" · ")}</p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-white/10 pt-3">
              <button
                type="button"
                onClick={() => setModalCandidateRank(null)}
                className="min-h-9 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-[13.5px] font-medium text-[#f1f3f7] hover:bg-white/[0.08]"
              >
                확인
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
    </ResearchCandidateReviewProvider>
  );
}

function ResearchHypotheses({
  response,
  variant = "default",
}: {
  response: AgentResponse;
  variant?: "drawer" | "embedded" | "workspace" | "default";
}) {
  const isWorkspace = variant === "workspace";
  const hypotheses = response.researchHypotheses ?? [];
  const hypothesisIntent = [
    "prepare_search_plan",
    "research_analysis",
    "research_workspace",
  ].includes(response.intentType);
  const providerBackedFallback =
    hypothesisIntent &&
    response.reasoningMeta?.fallbackUsed === true &&
    response.conversationRoute?.providerExpected === true;
  const persistedOrigins = hypotheses.map((hypothesis) => hypothesis.origin);
  const persistedOrigin = persistedOrigins.length > 0 &&
    persistedOrigins.every((origin) => origin === "local_fallback")
    ? "local"
    : persistedOrigins.length > 0 && persistedOrigins.every((origin) => origin === "provider_model")
      ? "model"
      : null;
  const hypothesisOrigin = persistedOrigin ?? (response.reasoningMeta == null
    ? "unknown"
    : response.reasoningMeta.fallbackUsed
      ? "local"
      : "model");
  if (!hypotheses.length && !providerBackedFallback) return null;
  if (!hypotheses.length) {
    return (
      <section
        className="rounded-xl border border-amber-500/25 bg-amber-950/15 px-3 py-3"
        aria-label="연구 가설 상태"
        data-testid="agent-research-hypotheses-unavailable"
      >
        <h3 className="text-sm font-semibold text-amber-100">AI 연구 가설 미생성</h3>
        <p className="mt-1 text-xs leading-relaxed text-amber-100/80">
          이번 요청에서는 검증 가능한 AI 가설을 받지 못했습니다. 탐색 초안은 실제 실험이나 검증된 가설이 아닙니다.
        </p>
      </section>
    );
  }
  return (
    <section
      className={isWorkspace
        ? "rx-hypo-section"
        : "space-y-3 rounded-xl border border-violet-500/25 bg-violet-950/15 px-3 py-3"}
      aria-label="검증 전 전략 가설"
      data-testid="agent-research-hypotheses"
    >
      <div className={isWorkspace ? "rx-hypo-head" : undefined}>
        <div>
          <h3 className={isWorkspace ? "" : "text-sm font-semibold text-violet-100"}>검증 전 전략 가설</h3>
          <p className={isWorkspace ? "mt-1 text-[13.5px] text-[#c8ced8]" : "mt-1 text-xs text-violet-200/80"}>
            가설은 아직 테스트되지 않았으며 저장 성과나 추천을 뜻하지 않습니다.
          </p>
        </div>
        <p
          className={isWorkspace ? "rx-origin-badge" : "mt-1 text-xs text-violet-200/70"}
          data-testid="agent-research-hypothesis-origin"
          data-origin={hypothesisOrigin}
        >
          {hypothesisOrigin === "local"
            ? "생성 출처: 로컬 규칙 기반 초안 · 외부 AI 모델이 생성한 내용이 아닙니다."
            : hypothesisOrigin === "model"
              ? "생성 출처: AI 모델 제안 · 실행 전 검증이 필요한 가설입니다."
              : "생성 출처: 확인 불가 · 이 기록에는 생성 경로가 저장되어 있지 않습니다."}
        </p>
      </div>
      <ol className="space-y-2.5">
        {hypotheses.slice(0, 3).map((hypothesis, index) => (
          <li key={`${index}:${hypothesis.titleKo}`} className={isWorkspace ? "rounded-lg border border-violet-400/15 bg-[#0e121b]/80 p-3.5" : "rounded-lg border border-violet-400/10 bg-slate-950/35 p-3"}>
            <h4 className={isWorkspace ? "text-[15px] font-semibold text-[#f1f3f7]" : "font-medium text-slate-100"}>{sanitizePrimaryUserText(hypothesis.titleKo)}</h4>
            <dl className={isWorkspace ? "rx-hypo-dl mt-2.5" : "mt-2 space-y-2 text-xs leading-relaxed"}>
              {[
                ["가설", hypothesis.hypothesisKo],
                ["근거가 되는 가정", hypothesis.rationaleKo],
                ["검증 가능한 예측", hypothesis.testablePredictionKo],
                ["기각 기준", hypothesis.falsificationCriteriaKo],
                ...(hypothesis.patternSpaceId
                  ? [[
                      "연결할 탐색 영역",
                      SEARCHABLE_PATTERN_SPACE_OPTIONS.find((space) => space.id === hypothesis.patternSpaceId)?.labelKo ?? "확인 불가",
                    ]]
                  : []),
                ...(hypothesis.assumptionsKo.length ? [["전제", hypothesis.assumptionsKo.join(" · ")]] : []),
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className={isWorkspace ? "" : "font-medium text-slate-400"}>{label}</dt>
                  <dd className={isWorkspace ? "" : "text-slate-200"}>{sanitizePrimaryUserText(value)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ol>
    </section>
  );
}

interface AgentMessageProps {
  query: string;
  response: AgentResponse | null;
  error: string | null;
  isLoading: boolean;
  timestamp?: string;
  onRetry?: () => void;
  onFollowUp?: (text: string, context?: AgentFollowUpContext) => void;
  onCancelPlan?: () => void;
  /** When true, omit inline approval trio — Approval Center owns it. */
  hideApprovalActions?: boolean;
  /** Hide only an exact duplicate saved report; preserve the conversation turn. */
  hideResearchReportSummary?: boolean;
  variant?: "drawer" | "embedded" | "workspace";
}

export function AgentMessage({
  query,
  response,
  error,
  isLoading,
  timestamp,
  onRetry,
  onFollowUp,
  onCancelPlan,
  hideApprovalActions = false,
  hideResearchReportSummary = false,
  variant = "drawer",
}: AgentMessageProps) {
  const isWorkspace = variant === "workspace";
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [devOpen, setDevOpen] = useState(false);

  const conclusion =
    response?.conclusionKo ||
    response?.interpretationKo?.split("\n\n")[0] ||
    "";
  const explanation =
    response?.explanationKo ||
    response?.interpretationKo?.split("\n\n").slice(1).join("\n\n") ||
    "";
  const recommended =
    response?.reasoningMeta && response?.proposedAction?.requiresApproval
      ? ""
      : response?.recommendedActionKo
        ? response.recommendedActionKo.endsWith(".") ||
          response.recommendedActionKo.endsWith("요") ||
          response.recommendedActionKo.endsWith("?")
          ? response.recommendedActionKo
          : `${response.recommendedActionKo}.`
        : "";
  const fullAnswer = sanitizePrimaryUserParagraphs([conclusion, explanation, recommended]);

  const evidenceLink = entityHref(response?.scope ?? null);
  const hasEvidence =
    (response?.facts.length ?? 0) > 0 || Boolean(response?.scope);

  return (
    <div className={isWorkspace ? "rx-turn-block" : "space-y-4"} data-testid="agent-message-turn">
      <div className={isWorkspace ? "rx-user-row-turn" : "flex justify-end"}>
        <div className={isWorkspace ? "flex items-end gap-2.5 max-w-[min(46rem,88%)]" : "flex max-w-[min(42rem,85%)] flex-col items-end gap-1"}>
          {timestamp ? (
            <time
              className={isWorkspace ? "rextora-agent-timestamp rx-turn-time pb-1" : "rextora-agent-timestamp text-[11px] text-slate-500"}
              dateTime={timestamp}
              data-testid="agent-user-timestamp"
            >
              {formatTime(timestamp)}
            </time>
          ) : null}
          <div
            className={isWorkspace
              ? "rx-user-bubble"
              : "rounded-2xl rounded-tr-md bg-sky-600/25 px-4 py-2.5 text-[15px] leading-relaxed text-slate-50 ring-1 ring-inset ring-sky-400/25"}
            data-testid="agent-user-bubble"
          >
            {query}
          </div>
        </div>
      </div>

      {isLoading && (
        <div
          className="flex items-start gap-3"
          data-testid="agent-thinking"
          aria-busy="true"
        >
          <div className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-600/15 ring-1 ring-emerald-500/25">
            <BrainCircuit className="size-4 animate-pulse text-emerald-400" />
          </div>
          <div className="flex-1 space-y-2 pt-1.5">
            <p className="text-sm text-slate-400" data-testid="agent-phase-label">
              생각 중…
            </p>
            <div className="h-2.5 w-2/3 animate-pulse rounded-full bg-slate-800" />
            <div className="h-2.5 w-1/2 animate-pulse rounded-full bg-slate-800" />
          </div>
        </div>
      )}

      {error && !isLoading && (
        <div className="flex items-start gap-3">
          <div className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-rose-600/20 ring-1 ring-rose-500/30">
            <AlertCircle className="size-4 text-rose-400" />
          </div>
          <div
            className="max-w-[min(42rem,92%)] rounded-2xl border border-rose-500/20 bg-rose-950/20 px-4 py-3 text-[15px] text-rose-100"
            data-testid="agent-turn-error"
          >
            <p>{error}</p>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg border border-rose-400/30 px-3 py-2 font-semibold text-rose-100 hover:bg-rose-500/10"
              >
                <RotateCcw className="size-4" aria-hidden />
                다시 시도
              </button>
            ) : null}
          </div>
        </div>
      )}

      {response && !isLoading && (
        <div className={isWorkspace ? "rx-ai-turn" : "flex items-start gap-3"}>
          {!isWorkspace ? (
            <div
              className="rextora-agent-response-avatar mt-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-600/15 ring-1 ring-emerald-500/25"
              aria-hidden="true"
            >
              <BrainCircuit className="size-4 text-emerald-400" />
            </div>
          ) : null}

          <div className={isWorkspace ? "rextora-agent-response-content min-w-0 flex-1 space-y-3.5" : "rextora-agent-response-content min-w-0 max-w-[min(42rem,92%)] flex-1 space-y-3"}>
            <div className={isWorkspace ? "rx-ai-meta-line" : undefined}>
              <time
                className={isWorkspace ? "rextora-agent-timestamp" : "rextora-agent-timestamp block text-[11px] text-slate-500"}
                dateTime={response.respondedAt}
                data-testid="agent-response-timestamp"
              >
                {formatTime(response.respondedAt)}
                {!isWorkspace && response.lifecycleStage
                  ? ` · ${LIFECYCLE_LABEL_KO[response.lifecycleStage]}`
                  : ""}
              </time>
              {isWorkspace && response.lifecycleStage ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="rx-stage-tag">{LIFECYCLE_LABEL_KO[response.lifecycleStage]}</span>
                </>
              ) : null}
            </div>

            {response.safetyBlocked && response.safetyReasonKo && (
              <div
                className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-950/25 px-3 py-2.5 text-sm text-amber-100"
                data-testid="agent-safety-banner"
              >
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-400" />
                <span>{response.safetyReasonKo}</span>
              </div>
            )}

            {response.conversationRoute?.providerExpected === true &&
            response.reasoningMeta?.fallbackUsed === true ? (
              <div
                role="status"
                aria-live="polite"
                className="rounded-xl border border-amber-500/35 bg-amber-950/25 px-3 py-2.5 text-sm leading-relaxed text-amber-100"
                data-testid="agent-provider-fallback-notice"
              >
                <p className="font-semibold">외부 AI 응답을 받지 못했습니다</p>
                <p className="mt-1">
                  아래 해석·제안은 외부 모델이 작성한 응답이 아닌 로컬 처리 결과입니다. 실제 연구 실행이나 검증된 성과를 뜻하지 않습니다.
                </p>
                {response.providerMeta?.errorKo ? (
                  <p className="mt-1 text-amber-100/80">
                    사유: {sanitizePrimaryUserText(response.providerMeta.errorKo)}
                  </p>
                ) : null}
                {response.providerMeta?.spendBudgetEstimate ? (
                  <div
                    className="mt-2 space-y-1 text-amber-100/90"
                    data-testid="agent-provider-budget-estimate"
                  >
                    <p>
                      요청 비용 상한 추정액 {providerUsdEstimate(response.providerMeta.spendBudgetEstimate.requestMaximumUsd)} · 실제 청구액이 아닙니다.
                    </p>
                    {response.providerMeta.spendBudgetEstimate.minimumLimitUsd !== null &&
                    response.providerMeta.spendBudgetEstimate.configuredLimitUsd !== null &&
                    response.providerMeta.spendBudgetEstimate.monthlyEstimatedCommittedUsd !== null ? (
                      <p>
                        {response.providerMeta.spendBudgetEstimate.monthUtc} UTC 기준 기존 추정·예약액 {providerUsdEstimate(response.providerMeta.spendBudgetEstimate.monthlyEstimatedCommittedUsd)} 포함 시 필요 최소 한도 {providerUsdEstimate(response.providerMeta.spendBudgetEstimate.minimumLimitUsd)} (현재 {providerUsdEstimate(response.providerMeta.spendBudgetEstimate.configuredLimitUsd)})
                      </p>
                    ) : null}
                    {response.providerMeta.spendBudgetEstimate.researchRunLimitUsd != null ? (
                      <p>
                        연구 계획 누적 추정·예약액 {response.providerMeta.spendBudgetEstimate.researchRunCommittedUsd == null ? "확인 불가" : providerUsdEstimate(response.providerMeta.spendBudgetEstimate.researchRunCommittedUsd)} · 계획 한도 {providerUsdEstimate(response.providerMeta.spendBudgetEstimate.researchRunLimitUsd)}
                        {response.providerMeta.spendBudgetEstimate.researchRunMinimumLimitUsd != null
                          ? ` · 이번 요청을 포함한 필요 최소 한도 ${providerUsdEstimate(response.providerMeta.spendBudgetEstimate.researchRunMinimumLimitUsd)}`
                          : ""}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {response.providerMeta?.errorCategory === "provider_spend_budget_not_configured" ||
                response.providerMeta?.errorCategory === "provider_spend_budget_blocked" ||
                response.providerMeta?.errorCategory === "provider_research_spend_budget_blocked" ? (
                  <Link
                    href="/settings#ai"
                    className="mt-2 inline-flex min-h-10 items-center text-amber-100 underline decoration-amber-200/60 underline-offset-4 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-200"
                    data-testid="agent-provider-budget-settings-link"
                  >
                    AI 사용 한도 설정 확인
                  </Link>
                ) : null}
              </div>
            ) : null}

            {response.sdkTrace ? (
              <div
                className="rounded-lg border border-slate-700/70 bg-slate-900/55 px-3 py-2 text-xs leading-relaxed text-slate-300"
                data-testid="agent-sdk-provenance"
              >
                <p className="font-medium text-slate-200">
                  검증 출처 · {response.sdkTrace.sdkPackage} ({response.sdkTrace.mode})
                </p>
                <p className="mt-0.5 text-slate-400">
                  추적 ID {response.sdkTrace.correlationId.slice(0, 8)} · 도구 호출 {response.sdkTrace.toolHandlersInvoked}건 · 거부된 변경 {response.sdkTrace.deniedBusinessActionCount}건 · 외부 요청 {response.sdkTrace.externalRequests}건
                </p>
                {response.sdkTrace.tools.length > 0 ? (
                  <p className="mt-0.5 text-slate-400">
                    근거: {response.sdkTrace.tools.map((t) => `${t.toolId}(${t.status}${t.provenance ? `:${t.provenance}` : ""})`).join(", ")}
                  </p>
                ) : null}
              </div>
            ) : null}

            {response.reasoningMeta?.fallbackUsed === false &&
            response.providerMeta?.spendBudgetEstimate ? (
              <div
                className="rounded-xl border border-slate-700/70 bg-slate-900/60 px-3 py-2.5 text-xs leading-relaxed text-slate-300"
                data-testid="agent-provider-budget-estimate"
                aria-label="외부 AI 요청 비용 추정 및 적용 한도"
              >
                <p>
                  외부 AI 요청 사전 예약 상한 추정액 {providerUsdEstimate(response.providerMeta.spendBudgetEstimate.requestMaximumUsd)} · 단가와 토큰 상한 기준이며 실제 청구액이 아닙니다.
                </p>
                {response.providerMeta.spendBudgetEstimate.configuredLimitUsd !== null &&
                response.providerMeta.spendBudgetEstimate.monthlyEstimatedCommittedUsd !== null ? (
                  <p className="mt-1">
                    {response.providerMeta.spendBudgetEstimate.monthUtc} UTC 월간 한도 {providerUsdEstimate(response.providerMeta.spendBudgetEstimate.configuredLimitUsd)} · 요청 전 추정·예약액 {providerUsdEstimate(response.providerMeta.spendBudgetEstimate.monthlyEstimatedCommittedUsd)}
                  </p>
                ) : null}
                {response.providerMeta.spendBudgetEstimate.researchRunLimitUsd !== undefined ? (
                  <p className="mt-1">
                    {response.providerMeta.spendBudgetEstimate.researchRunLimitUsd === null
                      ? "이 연구 계획에는 별도 AI 요청 한도가 설정되지 않아 월간 한도만 적용됩니다."
                      : `이 연구 계획의 AI 요청 한도 ${providerUsdEstimate(response.providerMeta.spendBudgetEstimate.researchRunLimitUsd)} · 요청 전 계획 누적액 ${response.providerMeta.spendBudgetEstimate.researchRunCommittedUsd == null ? "확인 불가" : providerUsdEstimate(response.providerMeta.spendBudgetEstimate.researchRunCommittedUsd)}`}
                  </p>
                ) : null}
              </div>
            ) : null}

            {response.decision?.situationKo && !response.reasoningMeta ? (
              <p
                className="text-xs text-slate-500"
                data-testid="agent-situation"
              >
                {response.decision.situationKo}
              </p>
            ) : null}

            <div
              className="space-y-2.5 text-[15px] leading-relaxed text-slate-100"
              data-testid="agent-conversational-answer"
            >
              <StreamingAnswer
                key={response.respondedAt + fullAnswer.slice(0, 24)}
                text={fullAnswer}
              />
            </div>

            {response.decision?.whyMattersKo &&
            (response.intentType === "follow_up_why" ||
              response.intentType === "explain_rejection" ||
              response.intentType === "explain_waiting") ? (
              <p
                className="text-xs text-slate-400"
                data-testid="agent-explainability-line"
              >
                {response.intentType === "explain_rejection"
                  ? "왜 거부 · "
                  : response.intentType === "explain_waiting"
                    ? "왜 대기 · "
                    : "왜 추천 · "}
                {response.decision.whyMattersKo}
              </p>
            ) : null}

            {response.intentType === "backtest_summary" ? (
              <AgentBacktestResultCard
                facts={response.facts}
                runId={response.scope?.runId}
                variant={variant}
              />
            ) : null}

            <AgentCandidatePairComparisonCard facts={response.facts} />

            {!hideResearchReportSummary ? (
              <ResearchReportSummary
                facts={response.facts}
                href={evidenceLink}
                jobId={response.scope?.jobId ?? ""}
                report={response.researchReport}
                onFollowUp={onFollowUp}
                variant={variant}
              />
            ) : null}
            <ResearchHypotheses response={response} variant={variant} />

            {response.actions.length > 0 &&
              !(
                hideApprovalActions &&
                (response.proposedAction?.requiresApproval ||
                  response.plan?.requiresApproval)
              ) && (
              <div data-testid="agent-primary-action">
                <ActionCard
                  action={response.actions[0]!}
                  plan={
                    hideApprovalActions
                      ? null
                      : response.plan
                  }
                  compact
                  onCancel={
                    !hideApprovalActions && response.plan?.requiresApproval
                      ? onCancelPlan
                      : undefined
                  }
                />
              </div>
            )}

            {hideApprovalActions &&
            (response.proposedAction?.requiresApproval ||
              response.plan?.requiresApproval) ? (
              <p
                className="text-xs text-amber-200/80"
                data-testid="agent-approval-requirement"
              >
                {response.plan?.typedCommand
                  ? "상단 승인 센터에서 승인하면 이 계획을 한 번 실행합니다."
                  : "상단 승인 센터에서 계획을 검토해 주세요."}
              </p>
            ) : null}

            {response.executionResult ? (
              <div
                className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100"
                data-testid="agent-execution-result"
              >
                <p className="font-semibold">
                  {sanitizePrimaryUserText(
                    response.executionResult.summaryKo ??
                      `실행 상태: ${response.executionResult.executionStatus}`,
                  )}
                </p>
              </div>
            ) : null}

            {hasEvidence && (
              <div
                className={isWorkspace ? "rx-accordion-box" : "rounded-xl border border-slate-800/80 bg-slate-950/40"}
                data-testid="agent-evidence-section"
              >
                <button
                  type="button"
                  onClick={() => setEvidenceOpen((o) => !o)}
                  className={isWorkspace
                    ? "rx-accordion-trigger"
                    : "flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm text-slate-400 hover:text-slate-200"}
                  aria-expanded={evidenceOpen}
                  data-testid="agent-evidence-toggle"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Database className="size-3.5" />
                    근거 자세히 보기
                  </span>
                  <ChevronDown
                    className={`size-4 transition-transform ${evidenceOpen ? "rotate-180" : ""}`}
                  />
                </button>
                {evidenceOpen && (
                  <div className={isWorkspace
                    ? "rx-accordion-body text-[13.5px] text-[#c8ced8]"
                    : "space-y-3 border-t border-slate-800/80 px-3 py-3 text-xs text-slate-400"}>
                    {evidenceLink ? (
                      <Link
                        href={evidenceLink}
                        className="inline-flex text-sky-400/90 hover:underline"
                        data-testid="agent-evidence-entity-link"
                      >
                        관련 검증 화면 열기
                      </Link>
                    ) : (
                      <p data-testid="agent-no-verified-evidence">
                        검증된 증거가 없습니다.
                      </p>
                    )}
                    {response.decision && (
                      <div
                        className="space-y-1 rounded-lg bg-slate-900/60 p-2"
                        data-testid="agent-decision-surface"
                      >
                        <p>
                          <span className="text-slate-500">이해 · </span>
                          {response.decision.situationKo}
                        </p>
                        <p>
                          <span className="text-slate-500">판단 · </span>
                          {response.decision.meaningKo}
                        </p>
                        <p>
                          <span className="text-slate-500">이유 · </span>
                          {response.decision.whyMattersKo}
                        </p>
                      </div>
                    )}
                    {response.facts.length > 0 && (
                      <dl className="space-y-1.5">
                        {response.facts.map((factItem, i) => (
                          <div
                            key={`${factItem.labelKo}-${i}`}
                            className="flex flex-wrap items-baseline gap-x-2"
                          >
                            <dt className="text-slate-500">{factItem.labelKo}</dt>
                            <dd className="text-slate-200">{factItem.value}</dd>
                            {factItem.source && SOURCE_LABELS[factItem.source] && (
                              <Link
                                href={SOURCE_LINKS[factItem.source] ?? "/dashboard"}
                                className="text-sky-400/80 hover:underline"
                              >
                                {SOURCE_LABELS[factItem.source]}
                              </Link>
                            )}
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                )}
              </div>
            )}

            {response.providerMeta?.usageRecordStatus === "failed" ? (
              <div
                role="status"
                aria-live="polite"
                className="rounded-xl border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-xs leading-relaxed text-amber-100"
                data-testid="agent-provider-usage-warning"
              >
                외부 AI 제공자 요청은 전송됐지만 사용량 기록을 저장하지 못했습니다. 이 요청의 토큰 수와 표준 요금 추정액을 확인할 수 없으므로 비용을 0으로 간주하지 마세요. 실제 청구액은 제공자 청구 내역에서 확인해야 합니다.
              </div>
            ) : null}

            {response.providerMeta && (
              <div
                className={isWorkspace ? "rx-accordion-box" : "rounded-xl border border-slate-800/60 bg-slate-950/30"}
                data-testid="agent-dev-details"
              >
                <button
                  type="button"
                  onClick={() => setDevOpen((o) => !o)}
                  className={isWorkspace
                    ? "rx-accordion-trigger text-[13px] text-[#a0a9b8]"
                    : "flex min-h-10 w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-slate-500 hover:text-slate-300"}
                  aria-expanded={devOpen}
                  data-testid="agent-dev-toggle"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Code2 className="size-3.5" />
                    개발자 세부정보
                  </span>
                  <ChevronDown
                    className={`size-3.5 transition-transform ${devOpen ? "rotate-180" : ""}`}
                  />
                </button>
                {devOpen && (
                  <p className={isWorkspace
                    ? "rx-accordion-body text-[13px] text-[#a0a9b8]"
                    : "border-t border-slate-800/60 px-3 py-2 text-xs text-slate-600"}>
                    제공자 {response.providerMeta.provider} ·{" "}
                    {response.providerMeta.model} ·{" "}
                    {response.providerMeta.latencyMs}ms
                    {response.providerMeta.cached ? " · 캐시" : ""}
                    {response.interpretationSource
                      ? ` · ${response.interpretationSource}`
                      : ""}
                  </p>
                )}
              </div>
            )}

            {response.followUpSuggestions &&
              response.followUpSuggestions.length > 0 &&
              onFollowUp && (
                <div
                  className="flex flex-wrap gap-2"
                  data-testid="agent-followups"
                >
                  {response.followUpSuggestions.slice(0, 3).map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => onFollowUp(chip)}
                      className={isWorkspace
                        ? "min-h-9 rounded-full border border-white/15 bg-[#121722] px-3.5 py-1.5 text-[13.5px] font-medium text-[#c8ced8] transition hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-[#6ef0c2]"
                        : "min-h-10 rounded-full border border-slate-700/80 px-3 py-1.5 text-sm text-slate-300 transition hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-100"}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              )}
          </div>
        </div>
      )}
    </div>
  );
}
