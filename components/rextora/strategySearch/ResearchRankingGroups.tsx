"use client";

import {
  GROUP_PATTERN,
  GROUP_PATTERN_CANONICAL,
  GROUP_SAFE,
  hasAuthoritativeRankingGroups,
  rankingGroupLabel,
  type ResearchRankingAuthoritySource,
  type ResearchRankingGroupView,
  type ResearchUnknownLegacyView,
} from "@/src/lib/rextora/researchRankingReadModel";
import { rankingGroupSummaryCounts } from "./rankingGroupCardVisual";
import { ResearchRankingGroupCard } from "./ResearchRankingGroupCard";

function asGroup(
  group: {
    rankingCompatibilityGroup?: string;
    engineCostModel?: string;
    rankingEligible?: boolean;
    bestCandidate?: ResearchRankingGroupView["bestCandidate"];
    bestPassedCandidate?: ResearchRankingGroupView["bestPassedCandidate"];
    bestFinalRecommendableCandidate?: ResearchRankingGroupView["bestFinalRecommendableCandidate"];
    topCandidates?: ResearchRankingGroupView["topCandidates"];
  } | null | undefined,
): ResearchRankingGroupView | null {
  if (
    !group ||
    (group.rankingCompatibilityGroup !== GROUP_SAFE &&
      group.rankingCompatibilityGroup !== GROUP_PATTERN_CANONICAL &&
      group.rankingCompatibilityGroup !== GROUP_PATTERN) ||
    group.rankingEligible !== true
  ) {
    return null;
  }
  return {
    rankingCompatibilityGroup: group.rankingCompatibilityGroup,
    engineCostModel:
      group.engineCostModel === GROUP_PATTERN_CANONICAL ||
      group.engineCostModel === GROUP_PATTERN ||
      group.engineCostModel === GROUP_SAFE
        ? group.engineCostModel
        : group.rankingCompatibilityGroup,
    rankingEligible: true,
    bestCandidate: group.bestCandidate ?? null,
    bestPassedCandidate: group.bestPassedCandidate ?? null,
    bestFinalRecommendableCandidate: group.bestFinalRecommendableCandidate ?? null,
    topCandidates: group.topCandidates ?? [],
  };
}

export function ResearchRankingGroups(props: {
  source: ResearchRankingAuthoritySource;
  unknownLegacy?: ResearchUnknownLegacyView | null;
  operatorFacing?: boolean;
  completedDashboardVariant?: boolean;
}) {
  const operatorFacing = props.operatorFacing === true;
  const completedVariant = props.completedDashboardVariant === true;
  const authoritative = hasAuthoritativeRankingGroups(props.source);
  if (!authoritative) {
    return (
      <section
        className="min-w-0 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4"
        data-testid="research-ranking-legacy-fallback"
      >
        <h3 className="text-sm font-semibold text-amber-100">기존 평가 형식</h3>
        <p className="mt-1 text-sm text-slate-300">
          이 기록은 그룹 순위 데이터가 없어 과거 호환 형식으로만 표시합니다.
          브라우저에서 SAFE/패턴 그룹을 새로 만들지 않습니다.
        </p>
        <p className="mt-2 text-xs text-slate-400">
          최고 점수 {props.source.bestScore ?? "없음"} · 후보{" "}
          {props.source.bestCandidateHash ?? "없음"}
        </p>
      </section>
    );
  }

  const groups = (props.source.rankingGroups ?? [])
    .map(asGroup)
    .filter((row): row is ResearchRankingGroupView => row != null);

  const summary = rankingGroupSummaryCounts(groups);

  return (
    <section
      className={
        "ss-ranking-groups min-w-0 space-y-3" +
        (completedVariant ? " ss-ranking-groups--completed" : "")
      }
      data-testid="research-ranking-groups"
    >
      <aside
        className={
          completedVariant
            ? "ss-completed-rank-principle"
            : "ss-rank-principle"
        }
        data-testid="ss-ranking-champ-rule"
      >
        {completedVariant ? (
          <span className="ss-completed-rank-principle__icon" aria-hidden="true">
            i
          </span>
        ) : null}
        <div>
          {completedVariant ? null : <strong>평가 원칙</strong>}
          <p className={completedVariant ? "ss-completed-type-helper" : undefined}>
            {completedVariant ? (
              <>
                <strong className="ss-completed-type-caption">평가 원칙</strong>{" "}
                전략군끼리 점수를 직접 비교하지 않습니다. 각 전략군은 독립적으로
                평가하며, 각 전략군 안에서 탐색 내부 기준을 통과한 대표 후보를
                표시합니다. 이는 독립 OOS·워크포워드 검증이나 AI 추천을 뜻하지 않습니다.
              </>
            ) : (
              "전략군끼리 점수를 직접 비교하지 않습니다. 각 전략군은 독립적으로 평가되며, 각 전략군 안에서 탐색 내부 기준을 통과한 대표 후보를 표시합니다. 이는 독립 OOS·워크포워드 검증이나 AI 추천을 뜻하지 않습니다."
            )}
          </p>
        </div>
      </aside>
      {completedVariant ? null : (
        <ul
          className="ss-rank-summary"
          data-testid="ss-ranking-group-summary"
          data-group-count={summary.groupCount}
          data-gate-passed-count={summary.gatePassedCount}
          data-gate-not-passed-count={summary.gateNotPassedCount}
        >
          <li>
            <span>전략군</span>
            <strong>{summary.groupCount}</strong>
          </li>
          <li data-summary="gate-passed">
            <span>탐색 게이트 통과 그룹</span>
            <strong>{summary.gatePassedCount}</strong>
          </li>
          <li data-summary="gate-not-passed">
            <span>통과 후보 없는 그룹</span>
            <strong>{summary.gateNotPassedCount}</strong>
          </li>
        </ul>
      )}
      <div
        className={
          completedVariant
            ? "ss-completed-ranking-group-grid"
            : "ss-ranking-group-grid grid grid-cols-1 gap-3 sm:grid-cols-2"
        }
      >
        {groups.map((group, index) => (
          <ResearchRankingGroupCard
            key={group.rankingCompatibilityGroup}
            group={group}
            operatorFacing={operatorFacing}
            completedDashboardVariant={completedVariant}
            animationIndex={completedVariant ? index : undefined}
          />
        ))}
      </div>
      {completedVariant ? null : (
      <p
        className="text-xs text-slate-500"
        data-testid="research-no-global-champion"
      >
        {operatorFacing
          ? "통합 기술 전략과 패턴 점수는 서로 비교하지 않습니다. 그룹을 한데 모아 순위를 만들지 않습니다."
          : "SAFE와 패턴 점수는 서로 비교하지 않습니다. 그룹을 한데 모아 순위를 만들지 않습니다."}
      </p>
      )}
      {props.unknownLegacy && props.unknownLegacy.count > 0 ? (
        <aside
          className="ss-ranking-legacy-note min-w-0 overflow-hidden rounded-xl border border-slate-700 p-4"
          data-testid="research-unknown-legacy"
        >
          <h3 className="text-sm font-semibold text-slate-200">
            {rankingGroupLabel("unknown_legacy")}
          </h3>
          <p className="mt-1 text-sm text-slate-400">
            평가 모델을 복원할 수 없는 기존 기록 {props.unknownLegacy.count}건.
            현재 순위에 포함되지 않으며 신규 승격 대상이 아닙니다.
          </p>
        </aside>
      ) : null}
    </section>
  );
}
