"use client";

import { useEffect, useMemo, useState } from "react";
import {
  fetchHeldOutValidationState,
  runHeldOutCandidateSetValidationRequest,
  runHeldOutValidationRequest,
} from "../heldOutValidationApi";
import type { HeldOutValidationState, ResearchResultCardView, StrategySearchJobDetail } from "../types";
import { Button } from "@/components/ui/primitives";

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "날짜 확인 불가" : date.toLocaleDateString("ko-KR");
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

export function HeldOutValidationPanel(props: {
  job: StrategySearchJobDetail;
  candidates?: Array<Pick<ResearchResultCardView, "candidateId" | "iteration" | "paramsHash" | "finalRecommendable">>;
}) {
  const [state, setState] = useState<HeldOutValidationState | null>(null);
  const [stateJobId, setStateJobId] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ jobId: string; candidateId: string; iteration: number } | null>(null);
  const [running, setRunning] = useState(false);
  const [selectedSet, setSelectedSet] = useState<Array<{ jobId: string; candidateRank: number; candidateId: string; iteration: number; paramsHash: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorJobId, setErrorJobId] = useState<string | null>(null);
  const loading = stateJobId !== props.job.id && errorJobId !== props.job.id;

  useEffect(() => {
    const controller = new AbortController();
    void fetchHeldOutValidationState(props.job.id, controller.signal)
      .then((next) => {
        setState(next);
        setStateJobId(props.job.id);
        if (next.result) {
          setSelected({
            jobId: props.job.id,
            candidateId: next.result.candidate.candidateId,
            iteration: next.result.candidate.iteration,
          });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError("독립 검증 상태를 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.");
          setErrorJobId(props.job.id);
        }
      });
    return () => controller.abort();
  }, [props.job.id]);

  const candidates = useMemo(() => (props.job.rankingGroups ?? [])
    .flatMap((group) => {
      const candidate = group.bestPassedCandidate;
      return candidate?.passed
        ? [{
            candidateId: candidate.candidateId,
            iteration: candidate.iteration,
            paramsHash: candidate.paramsHash,
            group: group.rankingCompatibilityGroup,
          }]
        : [];
    }), [props.job.rankingGroups]);
  const qualifiedCandidates = useMemo(() => (props.candidates ?? [])
    .flatMap((candidate, index) => candidate.finalRecommendable ? [{
      candidateRank: index + 1,
      candidateId: candidate.candidateId,
      iteration: candidate.iteration,
      paramsHash: candidate.paramsHash,
    }] : []), [props.candidates]);

  const currentState = stateJobId === props.job.id ? state : null;
  const currentSelection = selected?.jobId === props.job.id ? selected : null;
  const currentSet = selectedSet.filter((candidate) => candidate.jobId === props.job.id);
  if (currentState?.reservation == null) {
    if (loading || errorJobId !== props.job.id || !error) return null;
    return <p className="ss-holdout-panel__error" role="alert">{error}</p>;
  }
  const result = currentState.result;
  const terminal = result?.status === "evaluated" || result?.status === "insufficient_evidence";
  const unavailable = Boolean(currentState.unavailableReasonKo);
  const locked = terminal || running || unavailable;

  async function run() {
    if (!currentSelection || running || terminal || unavailable) return;
    setRunning(true);
    setError(null);
    try {
      const completed = await runHeldOutValidationRequest(props.job.id, {
        candidateId: currentSelection.candidateId,
        iteration: currentSelection.iteration,
      });
      setState((current) => current ? { ...current, result: completed } : current);
    } catch {
      setError("독립 검증을 완료하지 못했습니다. 탐색 결과는 변경되지 않았습니다.");
      setErrorJobId(props.job.id);
    } finally {
      setRunning(false);
    }
  }

  async function runSet() {
    if (currentSet.length < 2 || currentSet.length > 10 || running || unavailable) return;
    setRunning(true);
    setError(null);
    try {
      const completed = await runHeldOutCandidateSetValidationRequest(props.job.id, currentSet.map(({ jobId: _jobId, ...candidate }) => candidate));
      setState((current) => current ? { ...current, candidateSetResult: completed } : current);
    } catch {
      setError("고정 후보 묶음의 독립 비교 검증을 완료하지 못했습니다. 탐색 결과는 변경되지 않았습니다.");
      setErrorJobId(props.job.id);
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="ss-holdout-panel" data-testid="ss-heldout-panel" aria-labelledby="ss-heldout-title">
      <div className="ss-holdout-panel__heading">
        <div>
          <p className="ss-holdout-panel__eyebrow">검색 점수와 분리된 추가 검증</p>
          <h3 id="ss-heldout-title">예약 구간 독립 검증</h3>
        </div>
        <span className="ss-holdout-panel__badge">추천과 별도</span>
      </div>
      <p className="ss-holdout-panel__copy">
        {currentState.reservation.windows.map((window) => (
          <span key={window.id}>
            {window.label}: {formatDate(window.fromUtc)}–{formatDate(window.toUtc)}
          </span>
        ))}
        {" · "}{currentState.reservation.symbols.join(", ")} · {currentState.reservation.timeframe}
      </p>
      <p className="ss-holdout-panel__notice">
        이 구간은 탐색 점수·순위·통과 판정에 포함되지 않습니다. 결과는 독립 검증 기록이며 추천이나 Paper/Live 승인으로 간주되지 않습니다.
      </p>
      {currentState.unavailableReasonKo ? (
        <p className="ss-holdout-panel__error" role="status" data-testid="ss-heldout-unavailable">
          {currentState.unavailableReasonKo}
        </p>
      ) : null}

      {result ? (
        <div className="ss-holdout-panel__result" data-testid="ss-heldout-result" aria-live="polite">
          <strong>{result.status === "evaluated" ? "독립 검증 완료" : result.status === "insufficient_evidence" ? "근거 부족" : "저장된 검증 이어하기"}</strong>
          <span>선택된 적격 후보 · 반복 {result.candidate.iteration + 1}</span>
          {result.status === "insufficient_evidence" ? (
            <p>
              {typeof result.minimumTradesPerSymbol === "number" && result.minimumTradesPerSymbol > 0
                ? `거래 표본이 설정된 심볼별 최소 ${result.minimumTradesPerSymbol}회 기준에 미치지 못해 충분한 근거가 없습니다.`
                : "독립 검증의 표본 기준이 설정되지 않아 결과를 충분한 근거로 판정하지 않습니다."}
            </p>
          ) : null}
          {result.evaluation?.windows.map((window, index) => (
            <div className="ss-holdout-panel__metrics" key={`${window.window.id}-${window.symbol}-${index}`}>
              <strong>{window.window.label}</strong>
              <span>{window.symbol}</span>
              <span>수익률 {formatPercent(window.metrics.totalReturn)}</span>
              <span>MDD {formatPercent(window.metrics.mdd)}</span>
              <span>거래 {window.metrics.trades}회</span>
              <span>승률 {formatPercent(window.metrics.winRate)}</span>
              <span>수익계수 {window.metrics.profitFactor.toFixed(2)}</span>
            </div>
          ))}
          {!terminal ? (
            <Button type="button" disabled={running || unavailable} loading={running} onClick={() => void run()} data-testid="ss-heldout-run">
              저장된 독립 검증 이어하기
            </Button>
          ) : null}
          <small>추천 적격: 아니요 · 검색 순위는 변경되지 않았습니다.</small>
        </div>
      ) : (
        <>
          {candidates.length > 0 ? (
            <fieldset className="ss-holdout-panel__choices" disabled={locked}>
              <legend>독립 검증할 적격 후보를 선택하세요</legend>
              {candidates.map((candidate) => (
                <label key={`${candidate.candidateId}-${candidate.iteration}`}>
                  <input
                    type="radio"
                    name={`heldout-${props.job.id}`}
                    checked={currentSelection?.candidateId === candidate.candidateId && currentSelection.iteration === candidate.iteration}
                    onChange={() => setSelected({ jobId: props.job.id, candidateId: candidate.candidateId, iteration: candidate.iteration })}
                    data-testid="ss-heldout-candidate"
                  />
                  <span>적격 후보 · 반복 {candidate.iteration + 1}</span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="ss-holdout-panel__empty">독립 검증 요건을 충족한 후보가 없어 실행할 수 없습니다.</p>
          )}
          <Button
            type="button"
            disabled={!currentSelection || candidates.length === 0 || running || unavailable}
            loading={running}
            onClick={() => void run()}
            data-testid="ss-heldout-run"
          >
            {running ? "독립 검증 중…" : "선택 후보 독립 검증"}
          </Button>
        </>
      )}
      {currentState.candidateSetResult ? (
        <div className="ss-holdout-panel__result" data-testid="ss-heldout-candidate-set-result" aria-live="polite">
          <strong>고정 후보 묶음 독립 비교 · {currentState.candidateSetResult.status === "completed" ? "완료" : "이어하기 가능"}</strong>
          <p>동일한 예약 구간에서 비교한 별도 근거입니다. 추천 적격 또는 Paper/Live 승인으로 사용되지 않습니다.</p>
          {currentState.candidateSetResult.candidates.map((candidate) => (
            <div className="ss-holdout-panel__metrics" key={candidate.rank}>
              <strong>Top {candidate.rank} · {candidate.status === "evaluated" ? "평가 완료" : candidate.status === "insufficient_evidence" ? "근거 부족" : "대기"}</strong>
              {candidate.evaluatedWindows.map((window, index) => (
                <span key={`${window.symbol}-${window.windowLabel}-${index}`}>
                  {window.symbol} · {window.windowLabel} · 수익률 {formatPercent(window.totalReturn)} · MDD {formatPercent(window.mdd)} · 거래 {window.tradeCount}회
                </span>
              ))}
            </div>
          ))}
          {currentState.candidateSetResult.status !== "completed" ? (
            <Button type="button" disabled={running || unavailable} loading={running} onClick={() => void runSet()} data-testid="ss-heldout-candidate-set-resume">
              저장된 후보 묶음 이어하기
            </Button>
          ) : null}
        </div>
      ) : null}
      {!result && !currentState.candidateSetResult && qualifiedCandidates.length >= 2 ? (
        <div className="ss-holdout-panel__candidate-set" data-testid="ss-heldout-candidate-set">
          <fieldset disabled={locked}>
            <legend>같은 평가 기준의 최종 적격 후보 2~10개를 고정 비교</legend>
            {qualifiedCandidates.map((candidate) => {
              const checked = currentSet.some((item) => item.candidateRank === candidate.candidateRank);
              return (
                <label key={`${candidate.candidateId}-${candidate.iteration}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && currentSet.length >= 10}
                    onChange={() => setSelectedSet((current) => {
                      const forJob = current.filter((item) => item.jobId === props.job.id);
                      const others = current.filter((item) => item.jobId !== props.job.id);
                      const next = checked
                        ? forJob.filter((item) => item.candidateRank !== candidate.candidateRank)
                        : [...forJob, { jobId: props.job.id, ...candidate }].sort((a, b) => a.candidateRank - b.candidateRank);
                      return [...others, ...next];
                    })}
                    data-testid="ss-heldout-set-candidate"
                  />
                  <span>Top {candidate.candidateRank} · 반복 {candidate.iteration + 1}</span>
                </label>
              );
            })}
          </fieldset>
          <p>선택한 후보는 한 묶음으로 먼저 고정됩니다. 같은 구간 데이터로 순차 평가하며, 탐색 순위나 추천 판정은 바뀌지 않습니다.</p>
          <Button type="button" disabled={currentSet.length < 2 || running || unavailable} loading={running} onClick={() => void runSet()} data-testid="ss-heldout-candidate-set-run">
            {running ? "후보 묶음 검증 중…" : `선택 후보 ${currentSet.length}개 독립 비교`}
          </Button>
        </div>
      ) : null}
      {error && errorJobId === props.job.id ? <p className="ss-holdout-panel__error" role="alert">{error}</p> : null}
    </section>
  );
}
