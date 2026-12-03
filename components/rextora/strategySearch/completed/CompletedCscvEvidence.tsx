"use client";

import type { CscvEvaluation } from "@/src/lib/rextora/strategySearch/cscv";

const REASON_KO: Record<Extract<CscvEvaluation, { available: false }>["reason"], string> = {
  insufficient_candidates: "비교에 필요한 서로 다른 후보 수가 부족합니다.",
  insufficient_partitions: "서로 겹치지 않는 검증 구간이 4개 이상 필요합니다.",
  split_budget_exceeded: "검증 조합이 허용된 계산량을 초과했습니다.",
  evaluation_budget_exceeded: "검증 계산량이 허용 한도를 초과했습니다.",
  invalid_identity: "후보 식별 근거가 완전하지 않습니다.",
  invalid_partitions: "검증 구간의 길이·연속성·시간 정렬을 확인할 수 없습니다.",
  misaligned_matrix: "모든 후보의 구간별 결과가 일치하지 않습니다.",
  invalid_return: "유효하지 않은 구간 수익률이 포함되어 있습니다.",
  job_not_completed: "탐색이 완료된 뒤에 검증할 수 있습니다.",
  unsupported_search_protocol: "고정 예산·단일 탐색 공간 조건을 충족하지 않습니다.",
  multi_symbol_job: "여러 시장을 합산하는 검증 기준이 정의되어 있지 않습니다.",
  missing_data_evidence: "사용한 과거 데이터의 구간별 근거가 없습니다.",
  unverified_data_coverage: "일부 구간의 캔들 데이터 범위를 확인할 수 없습니다.",
  incomplete_trial_evidence: "후보별 전체 검증 구간 결과가 저장되어 있지 않습니다.",
};

export function CompletedCscvEvidence(props: { evidence?: CscvEvaluation }) {
  const evidence = props.evidence;
  if (!evidence) return null;
  return (
    <section className="ss-completed-cscv" data-testid="ss-completed-cscv" aria-label="CSCV 과적합 검증">
      <div className="ss-completed-cscv__heading">
        <div>
          <h3>CSCV 과적합 검증</h3>
          <p>후보 순위가 구간 표본에 따라 뒤집히는 빈도를 측정합니다.</p>
        </div>
        <span className={evidence.available ? "ss-completed-cscv__status ss-completed-cscv__status--available" : "ss-completed-cscv__status"}>
          {evidence.available ? "근거 확인됨" : "근거 부족"}
        </span>
      </div>
      {evidence.available ? (
        <dl className="ss-completed-cscv__metrics">
          <div><dt>PBO · 순위 반전 가능성</dt><dd data-testid="ss-cscv-pbo">{(evidence.pbo * 100).toFixed(1)}%</dd></div>
          <div><dt>후보</dt><dd>{evidence.candidateCount}</dd></div>
          <div><dt>구간</dt><dd>{evidence.partitionCount}</dd></div>
          <div><dt>분할 조합</dt><dd>{evidence.splitCount}</dd></div>
        </dl>
      ) : (
        <p className="ss-completed-cscv__reason" data-testid="ss-cscv-unavailable-reason">
          INSUFFICIENT_EVIDENCE · {REASON_KO[evidence.reason]}
        </p>
      )}
      <p className="ss-completed-cscv__note">
        이 값은 과거 표본 내 순위 안정성 진단이며 미래 손실 확률이나 승인 기준이 아닙니다. 독립 OOS·워크포워드·비용 및 위험 검증을 대체하지 않습니다.
      </p>
    </section>
  );
}
