/**
 * Research workspace summary — verified store snapshot for the Agent panel.
 * Read-only; never starts jobs or invents metrics.
 */

import type { FactItem } from "./types";
import {
  inferLifecycleStage,
  LIFECYCLE_LABEL_KO,
  LIFECYCLE_NEXT_MILESTONE_KO,
  type PipelineLifecycleStage,
} from "./lifecycleStage";
import {
  fetchBacktestFacts,
  fetchPaperStartFacts,
  fetchSearchStatusFacts,
  fetchStrategyFacts,
  fetchFirstRunFacts,
  type AgentDataViewer,
} from "./agentDataFetcher";
import type { AgentLifecycleContext } from "./types";
import type { ConversationEntityMemory } from "./conversationContext";
import { buildResearchSummaryDraft, type AgentPlanDraft } from "./planDrafts";

export interface ResearchWorkspaceSummary {
  /** Explicit/most-recent owner-visible search job for the live evidence panel. */
  searchJobId: string | null;
  /** Concrete owner-visible records used to populate completed timeline items. */
  completedSearchJobId?: string | null;
  completedBacktestRunId?: string | null;
  stage: PipelineLifecycleStage;
  stageLabelKo: string;
  currentResearchKo: string;
  jobsKo: string;
  topStrategyKo: string;
  riskKo: string;
  openApprovalsKo: string;
  blockedActionsKo: string;
  nextMilestoneKo: string;
  evidenceAvailable: boolean;
  /** Distinguishes an empty store from a store that could not be read. */
  evidenceReadStatus?: "available" | "empty" | "partial" | "unavailable";
  evidenceNoteKo: string;
  fetchedAt: string;
  plan: AgentPlanDraft;
}

function fv(facts: FactItem[], label: string): string | undefined {
  return facts.find((f) => f.labelKo === label)?.value;
}

interface FactReadResult {
  facts: FactItem[];
  failed: boolean;
}

async function readFactsSafely(read: () => Promise<FactItem[]>): Promise<FactReadResult> {
  try {
    return { facts: await read(), failed: false };
  } catch {
    // A failed evidence source must not discard successful independent reads.
    return { facts: [], failed: true };
  }
}

export async function buildResearchWorkspaceSummary(input?: {
  context?: AgentLifecycleContext | null;
  entities?: ConversationEntityMemory | null;
  viewer?: AgentDataViewer | null;
}): Promise<ResearchWorkspaceSummary> {
  const context = input?.context ?? null;
  const entities = input?.entities ?? null;
  const viewer = input?.viewer ?? null;

  let searchFacts: FactItem[] = [];
  let stratFacts: FactItem[] = [];
  let btFacts: FactItem[] = [];
  let paperFacts: FactItem[] = [];
  let firstRunFacts: FactItem[] = [];

  const [searchRead, strategyRead, backtestRead, paperRead, firstRunRead] =
    await Promise.all([
      readFactsSafely(() => fetchSearchStatusFacts(viewer, context?.jobId, { propagateReadErrors: true })),
      readFactsSafely(() => fetchStrategyFacts(undefined, viewer, { propagateReadErrors: true })),
      readFactsSafely(() => fetchBacktestFacts(undefined, viewer, {
        requestedRunId: context?.runId ?? null,
        propagateReadErrors: true,
      })),
      readFactsSafely(() => fetchPaperStartFacts(context, viewer, { propagateReadErrors: true })),
      readFactsSafely(() => fetchFirstRunFacts(undefined, { propagateReadErrors: true, viewer })),
    ]);
  searchFacts = searchRead.facts;
  stratFacts = strategyRead.facts;
  btFacts = backtestRead.facts;
  paperFacts = paperRead.facts;
  firstRunFacts = firstRunRead.facts;

  const merged = [
    ...firstRunFacts,
    ...searchFacts,
    ...stratFacts,
    ...btFacts,
    ...paperFacts,
  ];
  const evidenceReadFailed = [searchRead, strategyRead, backtestRead, paperRead]
    .some((result) => result.failed) ||
    fv(firstRunFacts, "최초 실행 모드") === "UNAVAILABLE";
  const stage = evidenceReadFailed ? "unknown" : inferLifecycleStage(merged);
  const total = searchRead.failed ? "확인 불가" : fv(searchFacts, "전체 탐색 작업") ?? "0개";
  const completed = searchRead.failed ? "확인 불가" : fv(searchFacts, "완료됨") ?? "0개";
  const running = searchRead.failed ? "확인 불가" : fv(searchFacts, "실행 중") ?? "0개";
  const searchJobId =
    fv(searchFacts, "선택 작업 ID") ?? fv(searchFacts, "최근 작업 ID") ?? null;
  const completedSearchJobId = fv(searchFacts, "최근 완료 탐색 ID") ?? null;
  const completedBacktestRunId =
    fv(btFacts, "선택 완료 백테스트 ID") ??
    fv(btFacts, "최근 완료 백테스트 ID") ??
    null;
  const selectedSearchStatusKo = fv(searchFacts, "선택 작업 상태");
  const latestSearchStatusKo = fv(searchFacts, "최근 작업 상태");
  const searchStatusKo = selectedSearchStatusKo ?? latestSearchStatusKo ?? null;
  const searchStatusLabel = selectedSearchStatusKo ? "선택 탐색" : "최근 탐색";
  const topStrategy =
    entities?.strategyLabel ??
    fv(btFacts, "전략 ID") ??
    fv(stratFacts, "모의매매 전략 이름") ??
    null;
  const mdd = fv(btFacts, "최대 낙폭(MDD)");
  const totalReturn = fv(btFacts, "총 수익률");
  const riskKo =
    mdd || totalReturn
      ? `수익률 ${totalReturn ?? "—"} · MDD ${mdd ?? "—"}`
      : "검증된 리스크 요약 없음";
  const openApprovals =
    entities?.pendingProposedAction?.summary ??
    (stage === "paper_ready" || stage === "live_review"
      ? "승인 대기 가능"
      : "없음");
  // First-run/status facts describe the application, not completed research
  // evidence. Only persisted Search, Backtest, or active Paper records qualify.
  const evidenceAvailable =
    searchFacts.some((item) =>
      ["최근 작업 ID", "선택 작업 ID"].includes(item.labelKo) && Boolean(item.value),
    ) ||
    btFacts.some((item) => item.labelKo === "최근 실행 ID" && Boolean(item.value)) ||
    paperFacts.some(
      (item) => item.labelKo === "활성 Paper 세션" && item.value !== "없음",
    );
  // First-run classification is application guidance, not a research-evidence store.
  const evidenceReadStatus = evidenceReadFailed
    ? evidenceAvailable ? "partial" as const : "unavailable" as const
    : evidenceAvailable ? "available" as const : "empty" as const;
  const plan = buildResearchSummaryDraft({
    stage,
    jobsTotal: total,
    jobsCompleted: completed,
    jobsRunning: running,
    topStrategy,
    riskNote: riskKo,
    openApprovals,
    blockedActions: "실전 주문 · SAFE 수정 · 자동 실행",
  });

  return {
    searchJobId,
    completedSearchJobId,
    completedBacktestRunId,
    stage,
    stageLabelKo: LIFECYCLE_LABEL_KO[stage],
    currentResearchKo: LIFECYCLE_LABEL_KO[stage],
    jobsKo: `전체 ${total} · 완료 ${completed} · 실행 중 ${running}${
      searchStatusKo ? ` · ${searchStatusLabel} ${searchStatusKo}` : ""
    }`,
    topStrategyKo: topStrategy ?? "검증된 주목 전략 없음",
    riskKo,
    openApprovalsKo: openApprovals,
    blockedActionsKo: "실전 주문 · SAFE 수정 · 자동 실행",
    nextMilestoneKo: LIFECYCLE_NEXT_MILESTONE_KO[stage],
    evidenceAvailable,
    evidenceReadStatus,
    evidenceNoteKo: evidenceReadStatus === "partial"
      ? "일부 저장 근거를 읽지 못했습니다. 표시된 내용은 확인 가능한 저장 데이터만 반영합니다."
      : evidenceReadStatus === "unavailable"
        ? "저장 근거를 읽지 못했습니다. 현재 데이터가 비어 있는지 판단할 수 없으므로 근거를 확인한 뒤 다시 시도하세요."
        : evidenceReadStatus === "available"
          ? "저장된 전략·탐색·백테스트·세션 데이터 기준"
          : "검증된 증거가 없습니다.",
    fetchedAt: new Date().toISOString(),
    plan,
  };
}
