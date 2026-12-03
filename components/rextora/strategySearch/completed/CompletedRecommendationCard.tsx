"use client";

import type { CompletedDashboardViewModel } from "./completedViewModel";
import { formatRecommendationCustomerName } from "./completedDisplayFormat";
import { CompletedRecommendationVisuals } from "./CompletedRecommendationVisuals";

export function CompletedRecommendationCard(props: {
  model: CompletedDashboardViewModel;
}) {
  const r = props.model.recommendation;
  if (!r) {
    const multiMarket = props.model.multiMarket;
    return (
      <section
        className="ss-completed-recommend ss-completed-recommend--empty"
        data-testid="ss-completed-recommendation-empty"
      >
        <h3 className="ss-completed-recommend__title">
          {multiMarket ? "시장별 결과 검토" : "탐색 게이트 통과 후보"}
        </h3>
        <p className="ss-completed-recommend__empty-copy">
          {multiMarket
            ? "여러 시장을 함께 평가했습니다. 시장별 독립 검증·추천 정책이 없어 단일 대표 후보를 선정하지 않았습니다."
            : "현재 탐색의 내부 게이트를 통과한 대표 후보가 없습니다. 목표 조건을 조정하거나 탐색 범위를 넓혀 다시 시도할 수 있습니다."}
        </p>
      </section>
    );
  }

  return (
    <section
      className="ss-completed-recommend ss-completed-recommend--enter"
      data-testid="ss-completed-recommendation"
    >
      <div className="ss-completed-recommend__head">
        <h3 className="ss-completed-recommend__title ss-completed-type-section">탐색 게이트 통과 후보</h3>
        <p className="ss-completed-recommend__hint ss-completed-type-helper">
          현재 탐색의 내부 기준을 통과한 대표 후보입니다. 독립 OOS·워크포워드 검증 전에는 AI 추천이나 Paper 승인 대상이 아닙니다.
        </p>
      </div>
      <p
        className="ss-completed-recommend__name ss-completed-type-major"
        data-testid="ss-completed-recommendation-name"
      >
        {formatRecommendationCustomerName({
          readableName: r.readableName,
          symbol: props.model.symbol,
          timeframe: props.model.timeframe,
        })}
      </p>
      <CompletedRecommendationVisuals
        recommendation={r}
        dataStable={props.model.dataStable}
        minScoreEnabled={props.model.minScoreEnabled}
      />
    </section>
  );
}
