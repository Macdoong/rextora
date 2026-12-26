"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { cleanStrategyDisplayName } from "../displayNames";
import { formatCount, historyStatusLabelKo, researchStatusLabelKo } from "../formatters";
import type { StrategySearchOperatorFormState } from "../formDefaults";
import { displayJobSearchTitle } from "../jobDisplayName";
import { SearchConfigManager } from "../SearchConfigManager";
import { buildSearchCompareHref } from "../searchJobComparison";
import {
  loadSearchJobExportModel,
  type SearchJobExportModel,
} from "../searchJobExport";
import type {
  StrategySearchJobDetail,
  StrategySearchJobSummary,
  StrategySearchTrialRow,
} from "../types";
import { V5_CONTEXT_HELP } from "./v5Constants";
import { canonicalStrategyFamilyLabelKo } from "./candidateIdentityReconciliation";
import { ResearchDeletionDialog } from "./ResearchDeletionDialog";
import { formatOptionalCountKo } from "@/src/lib/rextora/ui/dataState";

export interface StorageSummarySnapshot {
  totalJobs: number | null;
  activeJobs: number | null;
  archivedJobs: number | null;
  totalTrialFiles: number | null;
  top10Files: number | null;
  totalBytes: number | null;
  inventoryComplete: boolean;
  rawTrialRetentionPolicy: string | null;
}

export type ActiveModalState =
  | null
  | { kind: "configs" }
  | { kind: "compare" }
  | { kind: "print" }
  | { kind: "delete"; jobId: string; title: string }
  | { kind: "candidate"; trial: StrategySearchTrialRow }
  | { kind: "promoteConfirm"; trial: StrategySearchTrialRow };

function formatBytes(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return "미집계";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function dotTone(status: string): string {
  if (status === "completed") return "var(--ss-brand)";
  if (status === "failed") return "var(--ss-danger)";
  if (status === "paused" || status === "interrupted" || status === "cancelled") {
    return "var(--ss-warn)";
  }
  return "var(--ss-sky)";
}

export function StrategySearchV5Overlays(props: {
  historyOpen: boolean;
  inspectorOpen: boolean;
  modal: ActiveModalState;
  helpTopicKey: string | null;
  jobs: StrategySearchJobSummary[];
  archivedJobs: StrategySearchJobSummary[];
  selectedJobId: string | null;
  detail: StrategySearchJobDetail | null;
  form: StrategySearchOperatorFormState;
  sessionUserId?: string;
  canRunResearch: boolean;
  registering: boolean;
  storageSummary: StorageSummarySnapshot | null;
  storageError: string | null;
  generationMeta: {
    generationCount: number;
    latestWeaknessKo: string | null;
    latestAdjustmentKo: string | null;
  } | null;
  onCloseDrawers: () => void;
  onCloseModal: () => void;
  onCloseHelp: () => void;
  onSelectJob: (jobId: string) => void;
  onFormChange: (next: StrategySearchOperatorFormState) => void;
  onArchiveJob: (jobId: string) => void;
  onRestoreJob: (jobId: string) => void;
  onOpenDelete: (jobId: string, title: string) => void;
  onDeleted: (jobId: string, warning?: string) => void;
  onOpenPromoteConfirm: (trial: StrategySearchTrialRow) => void;
  onConfirmPromote: (trial: StrategySearchTrialRow) => void;
  onRegisterForBacktest: (iteration: number) => void;
  onToast: (msg: string) => void;
}) {
  const {
    historyOpen,
    inspectorOpen,
    modal,
    helpTopicKey,
    jobs,
    archivedJobs,
    selectedJobId,
    detail,
    form,
    sessionUserId,
    canRunResearch,
    registering,
    storageSummary,
    storageError,
    generationMeta,
    onCloseDrawers,
    onCloseModal,
    onCloseHelp,
    onSelectJob,
    onFormChange,
    onArchiveJob,
    onRestoreJob,
    onOpenDelete,
    onDeleted,
    onOpenPromoteConfirm,
    onConfirmPromote,
    onRegisterForBacktest,
  } = props;

  const [histFilter, setHistFilter] = useState("");
  const [histScope, setHistScope] = useState<"all" | "active" | "done" | "archived">("all");
  const [histLimit, setHistLimit] = useState(20);
  const [printModel, setPrintModel] = useState<SearchJobExportModel | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);
  const [compareLeftId, setCompareLeftId] = useState<string>("");
  const [compareRightId, setCompareRightId] = useState<string>("");

  // ESC closes open overlays
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (modal?.kind === "delete") return; // Native dialog handles Escape, including its busy guard.
      if (modal) onCloseModal();
      else if (helpTopicKey) onCloseHelp();
      else if (historyOpen || inspectorOpen) onCloseDrawers();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modal, helpTopicKey, historyOpen, inspectorOpen, onCloseModal, onCloseHelp, onCloseDrawers]);

  // Populate print report model cleanly when modal opens
  useEffect(() => {
    if (modal?.kind !== "print" || !detail?.id) return;
    let cancelled = false;
    void loadSearchJobExportModel(detail.id).then((res) => {
      if (cancelled) return;
      if (res.ok) {
        setPrintModel(res.model);
        setPrintError(null);
      } else {
        setPrintModel(null);
        setPrintError(res.error);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [modal, detail?.id]);

  const sourceList = histScope === "archived" ? archivedJobs : jobs;
  const filteredHist = sourceList
    .filter((j) => {
      if (histScope === "active") {
        return ["queued", "running", "pause_requested", "paused", "interrupted"].includes(j.status);
      }
      if (histScope === "done") {
        return ["completed", "cancelled", "failed"].includes(j.status);
      }
      return true;
    })
    .filter((j) => {
      const q = histFilter.trim().toLowerCase();
      if (!q) return true;
      return (
        displayJobSearchTitle(j).toLowerCase().includes(q) ||
        j.symbols.join(",").toLowerCase().includes(q)
      );
    });
  const visibleHist = filteredHist.slice(0, histLimit);

  const comparableJobs = jobs.filter((j) => j.status === "completed" || j.status === "cancelled");
  const effectiveCompareLeftId =
    compareLeftId ||
    (selectedJobId && comparableJobs.some((j) => j.id === selectedJobId)
      ? selectedJobId
      : comparableJobs[0]?.id ?? "");
  const effectiveCompareRightId =
    compareRightId ||
    (comparableJobs.find((j) => j.id !== effectiveCompareLeftId)?.id ??
      comparableJobs[1]?.id ??
      "");
  const leftJob = comparableJobs.find((j) => j.id === effectiveCompareLeftId) ?? null;
  const rightJob = comparableJobs.find((j) => j.id === effectiveCompareRightId) ?? null;
  const helpEntry = helpTopicKey ? V5_CONTEXT_HELP[helpTopicKey] : null;

  return (
    <>
      {/* Backdrop for Drawers */}
      {historyOpen || inspectorOpen ? (
        <div
          className="drawer-backdrop"
          aria-hidden="true"
          onClick={onCloseDrawers}
        />
      ) : null}

      {/* Left History Drawer (SS-34, SS-50) */}
      {historyOpen ? (
        <aside
          className="drawer-panel is-left"
          aria-label="탐색 이력"
          data-testid="ss-v5-history-drawer"
        >
          <div className="drawer-inner">
            <div className="drawer-head">
              <h2>탐색 이력</h2>
              <button type="button" className="top-btn" onClick={onCloseDrawers}>
                닫기
              </button>
            </div>

            <input
              type="search"
              className="input"
              style={{ height: 35, fontSize: 13.5 }}
              value={histFilter}
              placeholder="종목 또는 탐색 이름 검색…"
              onChange={(e) => setHistFilter(e.target.value)}
            />

            <div className="choice-row">
              {(
                [
                  ["all", "전체"],
                  ["active", "진행·중단"],
                  ["done", "완료·NO_REC"],
                  ["archived", "보관함"],
                ] as const
              ).map(([sc, lbl]) => (
                <button
                  key={sc}
                  type="button"
                  className={`choice-pill ${histScope === sc ? "is-selected" : ""}`}
                  style={{ padding: "4px 9px", fontSize: 12.5 }}
                  onClick={() => setHistScope(sc)}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div style={{ fontSize: 12.5, color: "var(--ss-muted)" }}>
              {histScope === "archived"
                ? `보관된 탐색 ${archivedJobs.length}건`
                : filteredHist.length === 0
                  ? "표시할 탐색 기록 없음 (0건)"
                  : `최근 탐색 기록 ${visibleHist.length} / ${filteredHist.length}건`}
            </div>

            <div style={{ display: "grid", gap: 4 }}>
              {visibleHist.length === 0 ? (
                <div style={{ padding: 12, fontSize: 13, color: "var(--ss-muted)" }}>
                  해당 조건의 탐색 기록이 없습니다.
                </div>
              ) : (
                visibleHist.map((j) => {
                  const active = j.id === selectedJobId;
                  const canArchive =
                    canRunResearch &&
                    ["completed", "cancelled", "failed"].includes(j.status) &&
                    histScope !== "archived";
                  return (
                    <div
                      key={j.id}
                      className={`hist-row ${active ? "is-active" : ""}`}
                    >
                      <button
                        type="button"
                        style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", width: "100%" }}
                        onClick={() => {
                          onSelectJob(j.id);
                          onCloseDrawers();
                        }}
                      >
                        <div className="hist-row-top">
                          <span className="hist-row-title">
                            <span
                              className="status-dot"
                              style={{ background: dotTone(j.status) }}
                            />
                            <span className="txt">{displayJobSearchTitle(j)}</span>
                          </span>
                          <span className="tnum" style={{ fontSize: 12, color: "var(--ss-muted)" }}>
                            {j.timeframe}
                          </span>
                        </div>
                        <div className="hist-row-sub">
                          {j.symbols.join(", ")} ·{" "}
                          {historyStatusLabelKo(j.status, {
                            completionReason: j.completionReason,
                            preservedCandidateCount: j.preservedCandidateCount,
                          })}
                          {j.qualifiedCount != null ? ` · 합격 ${formatCount(j.qualifiedCount)}` : ""}
                        </div>
                      </button>
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <Link
                          href={`/results?jobId=${encodeURIComponent(j.id)}`}
                          className="inline-link"
                          style={{ fontSize: 12 }}
                        >
                          결과 열기 ↗
                        </Link>
                        {histScope === "archived" && canRunResearch ? (
                          <button
                            type="button"
                            className="inline-link"
                            style={{ fontSize: 12, color: "var(--ss-sky)" }}
                            onClick={() => onRestoreJob(j.id)}
                          >
                            복원
                          </button>
                        ) : canArchive ? (
                          <button
                            type="button"
                            className="inline-link"
                            style={{ fontSize: 12, color: "var(--ss-muted)" }}
                            onClick={() => onArchiveJob(j.id)}
                          >
                            보관
                          </button>
                        ) : null}
                        {canRunResearch && ["completed", "cancelled", "failed"].includes(j.status) ? (
                          <button type="button" className="inline-link" style={{ fontSize: 12 }}
                            onClick={() => onOpenDelete(j.id, displayJobSearchTitle(j))}>삭제 영향</button>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {filteredHist.length > visibleHist.length ? (
              <button
                type="button"
                className="btn btn-neutral btn-sm"
                onClick={() => setHistLimit((n) => n + 10)}
              >
                이전 10건 더 보기
              </button>
            ) : null}
          </div>
        </aside>
      ) : null}

      {/* Right Evidence & Storage Inspector Drawer (SS-29, SS-49) */}
      {inspectorOpen ? (
        <aside
          className="drawer-panel is-right"
          aria-label="실행 근거 및 저장소"
          data-testid="ss-v5-inspector-drawer"
        >
          <div className="drawer-inner">
            <div className="drawer-head">
              <h2>실행 근거 · 저장소</h2>
              <button type="button" className="top-btn" onClick={onCloseDrawers}>
                닫기
              </button>
            </div>

            <div style={{ display: "grid", gap: 8, paddingBottom: 12, borderBottom: "1px solid var(--ss-hairline)" }}>
              <div style={{ fontSize: 12.5, color: "var(--ss-muted)" }}>선택된 연구 작업</div>
              {detail ? (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13.5 }}>
                    <span>시장 · 주기</span>
                    <strong className="tnum">
                      {detail.symbols.join(", ")} · {detail.timeframe}
                    </strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13.5 }}>
                    <span>상태</span>
                    <strong>{researchStatusLabelKo(detail.status)}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13.5 }}>
                    <span>실주문 차단</span>
                    <strong style={{ color: "var(--ss-danger-ink)" }}>차단됨 (연구 전용)</strong>
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 13, color: "var(--ss-muted)" }}>선택된 작업 없음</div>
              )}
            </div>

            {detail ? (
              <section className="generation-evidence" aria-label="세대 진단 · 공간 변이">
                <h3>세대 진단 · 공간 변이</h3>
                {generationMeta ? (
                  <>
                    <span className="generation-count">{generationMeta.generationCount}세대 기록</span>
                    <div><strong>최근 약점</strong><span>{generationMeta.latestWeaknessKo ?? "기록 없음"}</span></div>
                    <div><strong>적용된 보정</strong><span>{generationMeta.latestAdjustmentKo ?? "기록 없음"}</span></div>
                  </>
                ) : <p>이 작업의 세대 진단 기록은 아직 확인되지 않았습니다.</p>}
              </section>
            ) : null}

            <div style={{ display: "grid", gap: 8 }}>
              <div style={{ fontSize: 12.5, color: "var(--ss-muted)" }}>
                대용량 저장소 진단 (250ms 한도 · null 보존)
              </div>
              {storageError ? (
                <div style={{ fontSize: 13, color: "var(--ss-warn-ink)" }}>{storageError}</div>
              ) : storageSummary ? (
                <div style={{ display: "grid", gap: 6, fontSize: 13 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>활성 / 전체 작업</span>
                    <strong className="tnum">
                      {storageSummary.activeJobs != null && storageSummary.totalJobs != null
                        ? `${storageSummary.activeJobs.toLocaleString("ko-KR")} / ${storageSummary.totalJobs.toLocaleString("ko-KR")}건`
                        : "미집계"}
                    </strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>보관함 작업</span>
                    <strong className="tnum">
                      {storageSummary.archivedJobs != null
                        ? `${storageSummary.archivedJobs.toLocaleString("ko-KR")}건`
                        : "미집계"}
                    </strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>인벤토리 완결성</span>
                    <strong>{storageSummary.inventoryComplete ? "완료" : "부분 / 미완결"}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>총 시행 파일 수</span>
                    <strong className="tnum">
                      {storageSummary.totalTrialFiles != null
                        ? storageSummary.totalTrialFiles.toLocaleString("ko-KR")
                        : "미집계"}
                    </strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>전체 용량</span>
                    <strong className="tnum">{formatBytes(storageSummary.totalBytes)}</strong>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--ss-muted)" }}>
                    보존 정책: {storageSummary.rawTrialRetentionPolicy ?? "미확인"}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13, color: "var(--ss-muted)" }}>저장소 요약 확인 중…</div>
              )}
            </div>

            {detail ? (
              <details style={{ fontSize: 12, color: "var(--ss-muted)" }}>
                <summary style={{ cursor: "pointer" }}>기술 작업 식별자</summary>
                <code>{detail.id}</code>
              </details>
            ) : null}
          </div>
        </aside>
      ) : null}

      {/* Contextual Help Popover */}
      {helpEntry ? (
        <div
          className="help-popover"
          role="dialog"
          aria-modal="false"
          aria-label={helpEntry.title}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <strong style={{ fontSize: 15.5, color: "var(--ss-ink)" }}>{helpEntry.title}</strong>
            <button type="button" className="top-btn" onClick={onCloseHelp}>
              닫기
            </button>
          </div>
          <p style={{ margin: 0, fontSize: 14, color: "var(--ss-ink-2)", lineHeight: 1.52 }}>
            {helpEntry.body}
          </p>
          <div style={{ fontSize: 12.5, color: "var(--ss-muted)" }}>{helpEntry.caveat}</div>
        </div>
      ) : null}

      {/* Modals */}
      {modal?.kind === "delete" ? (
        <ResearchDeletionDialog key={modal.jobId} jobId={modal.jobId} title={modal.title}
          onClose={onCloseModal} onDeleted={(warning) => onDeleted(modal.jobId, warning)} />
      ) : null}
      {modal && modal.kind !== "delete" ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCloseModal();
          }}
        >
          <div className="modal-card" style={{ maxWidth: modal.kind === "compare" ? 840 : modal.kind === "promoteConfirm" ? 480 : 720 }}>
            {modal.kind === "configs" ? (
              <>
                <div className="modal-head">
                  <h3>탐색 설정 프리셋 관리</h3>
                  <button type="button" className="top-btn" onClick={onCloseModal}>
                    닫기 (ESC)
                  </button>
                </div>
                <SearchConfigManager
                  form={form}
                  sessionUserId={sessionUserId}
                  onChange={onFormChange}
                  onConfigLoaded={() => onCloseModal()}
                />
              </>
            ) : modal.kind === "compare" ? (
              <>
                <div className="modal-head">
                  <h3>탐색 결과 비교</h3>
                  <button type="button" className="top-btn" onClick={onCloseModal}>
                    닫기 (ESC)
                  </button>
                </div>
                <div style={{ fontSize: 13.5, color: "var(--ss-muted)" }}>
                  SAFE 계열과 PATTERN 계열은 서로 다른 체결 모델이므로 동일 계열 내에서만 비교합니다.
                </div>
                {comparableJobs.length < 2 ? (
                  <div className="notice-strip">
                    <span>비교하려면 완료 또는 취소된 탐색이 2건 이상 필요합니다.</span>
                  </div>
                ) : (
                  <>
                    <div className="form-split">
                      <div className="field">
                        <div className="field-label">
                          <span>기준 탐색</span>
                        </div>
                        <select
                          className="input"
                          value={effectiveCompareLeftId}
                          onChange={(e) => setCompareLeftId(e.target.value)}
                        >
                          {comparableJobs.map((j) => (
                            <option key={j.id} value={j.id}>
                              {displayJobSearchTitle(j)} ({j.symbols.join(",")} {j.timeframe})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <div className="field-label">
                          <span>비교할 탐색</span>
                        </div>
                        <select
                          className="input"
                          value={effectiveCompareRightId}
                          onChange={(e) => setCompareRightId(e.target.value)}
                        >
                          {comparableJobs.map((j) => (
                            <option key={j.id} value={j.id}>
                              {displayJobSearchTitle(j)} ({j.symbols.join(",")} {j.timeframe})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {leftJob && rightJob ? (
                      <div className="data-table-wrap">
                        <table className="cand-table" style={{ minWidth: "100%" }}>
                          <thead>
                            <tr>
                              <th>항목</th>
                              <th>{displayJobSearchTitle(leftJob)}</th>
                              <th>{displayJobSearchTitle(rightJob)}</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr>
                              <td>상태</td>
                              <td>{historyStatusLabelKo(leftJob.status)}</td>
                              <td>{historyStatusLabelKo(rightJob.status)}</td>
                            </tr>
                            <tr>
                              <td>시장 · 주기</td>
                              <td className="tnum">
                                {leftJob.symbols.join(", ")} · {leftJob.timeframe}
                              </td>
                              <td className="tnum">
                                {rightJob.symbols.join(", ")} · {rightJob.timeframe}
                              </td>
                            </tr>
                            <tr>
                              <td>평가 / 합격</td>
                              <td className="tnum">
                                {formatOptionalCountKo(leftJob.evaluatedCount ?? leftJob.completedIterations ?? null, { unit: "건" })} /{" "}
                                {formatOptionalCountKo(leftJob.qualifiedCount ?? null, { unit: "건" })}
                              </td>
                              <td className="tnum">
                                {formatOptionalCountKo(rightJob.evaluatedCount ?? rightJob.completedIterations ?? null, { unit: "건" })} /{" "}
                                {formatOptionalCountKo(rightJob.qualifiedCount ?? null, { unit: "건" })}
                              </td>
                            </tr>
                            <tr>
                              <td>최고 순수익 / MDD</td>
                              <td className="tnum">
                                {leftJob.bestReturn != null ? `${(leftJob.bestReturn * 100).toFixed(1)}%` : "—"} /{" "}
                                {leftJob.bestMdd != null ? `${(leftJob.bestMdd * 100).toFixed(1)}%` : "—"}
                              </td>
                              <td className="tnum">
                                {rightJob.bestReturn != null ? `${(rightJob.bestReturn * 100).toFixed(1)}%` : "—"} /{" "}
                                {rightJob.bestMdd != null ? `${(rightJob.bestMdd * 100).toFixed(1)}%` : "—"}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </>
                )}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <Link
                    href={buildSearchCompareHref({ left: effectiveCompareLeftId || selectedJobId, right: effectiveCompareRightId || null })}
                    className="btn btn-primary btn-sm"
                  >
                    전체 비교 워크스페이스 열기 ↗
                  </Link>
                </div>
              </>
            ) : modal.kind === "print" ? (
              <>
                <div className="modal-head">
                  <h3>인쇄용 탐색 보고서 미리보기</h3>
                  <button type="button" className="top-btn" onClick={onCloseModal}>
                    닫기 (ESC)
                  </button>
                </div>
                {printError ? (
                  <div className="notice-strip is-danger">
                    <span>{printError}</span>
                  </div>
                ) : printModel ? (
                  <div style={{ display: "grid", gap: 12 }}>
                    <div>
                      <strong>{printModel.searchName}</strong>
                      <div className="tnum" style={{ fontSize: 13, color: "var(--ss-muted)" }}>
                        {printModel.symbol} · {printModel.timeframe} · {printModel.statusLabel} · 소요 {printModel.elapsed}
                      </div>
                    </div>
                    <div style={{ fontSize: 14, color: "var(--ss-ink-2)" }}>
                      {printModel.disclaimer}
                    </div>
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                      <Link
                        href={`/strategy-search/${encodeURIComponent(detail?.id ?? "")}/report`}
                        target="_blank"
                        className="btn btn-neutral btn-sm"
                      >
                        전체 보고서 페이지 열기 ↗
                      </Link>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => window.print()}
                      >
                        인쇄 대화상자
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 13.5, color: "var(--ss-muted)" }}>
                    인쇄용 요약을 불러오는 중…
                  </div>
                )}
              </>
            ) : modal.kind === "candidate" ? (
              <>
                <div className="modal-head">
                  <h3>
                    {cleanStrategyDisplayName(
                      modal.trial.readableName?.trim() || `합격 전략 #${modal.trial.iteration}`,
                    )}{" "}
                    — 후보 근거 상세
                  </h3>
                  <button type="button" className="top-btn" onClick={onCloseModal}>
                    닫기 (ESC)
                  </button>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, fontSize: 13.5, color: "var(--ss-ink-2)" }}>
                  <span>
                    <strong>전략군:</strong>{" "}
                    {canonicalStrategyFamilyLabelKo(
                      modal.trial.strategyFamily,
                      modal.trial.strategyFamilyLabelKo,
                    ) ?? "전략군 미확인"}
                  </span>
                  <span>·</span>
                  <span>
                    <strong>후보 ID:</strong> {modal.trial.candidateId || "미확인"}
                  </span>
                  <span>·</span>
                  <span>
                    <strong>회차:</strong> #{modal.trial.iteration}
                  </span>
                  <span>·</span>
                  <span>
                    <strong>비용 1.5x:</strong>{" "}
                    {modal.trial.stressPassed === true ? "통과" : modal.trial.stressPassed === false ? "미달" : "미실행"}
                  </span>
                </div>
                <div className="theater-kpis tnum" style={{ borderTop: "1px solid var(--ss-hairline)", paddingTop: 12 }}>
                  <div>
                    <span>순수익률 (Net)</span>
                    <strong style={{ color: "var(--ss-brand)" }}>
                      {modal.trial.totalReturn != null
                        ? `${modal.trial.totalReturn >= 0 ? "+" : ""}${(modal.trial.totalReturn * 100).toFixed(2)}%`
                        : "—"}
                    </strong>
                  </div>
                  <div>
                    <span>최대 하락폭 (MDD)</span>
                    <strong>
                      {modal.trial.mdd != null ? `${(modal.trial.mdd * 100).toFixed(2)}%` : "—"}
                    </strong>
                  </div>
                  <div>
                    <span>거래 수 · 손익비</span>
                    <strong>
                      {modal.trial.trades ?? "—"}회 · PF{" "}
                      {modal.trial.profitFactor != null ? modal.trial.profitFactor.toFixed(2) : "—"}
                    </strong>
                  </div>
                </div>
                {modal.trial.params ? (
                  <div className="h27-parameter-snapshot">
                    <div style={{ fontSize: 12.5, color: "var(--ss-muted)", marginBottom: 4 }}>
                      적용 파라미터 스냅샷
                    </div>
                    <pre tabIndex={0} aria-label="적용 파라미터 스냅샷"><code>{JSON.stringify(modal.trial.params, null, 2)}</code></pre>
                  </div>
                ) : (
                  <p className="val-why" role="note">
                    적용 파라미터 스냅샷 미로드
                  </p>
                )}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-neutral btn-sm"
                    disabled={!canRunResearch || registering || (detail?.symbols.length ?? 1) > 1}
                    onClick={() => onRegisterForBacktest(modal.trial.iteration)}
                  >
                    백테스트 실행 ↗
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!canRunResearch || registering || (detail?.symbols.length ?? 1) > 1 || modal.trial.promotionEligible !== true}
                    onClick={() => onOpenPromoteConfirm(modal.trial)}
                  >
                    전략 라이브러리에 등록
                  </button>
                </div>
                {modal.trial.promotionEligible !== true ? (
                  <p className="val-why" role="note">서버가 이 후보의 등록 자격을 확인하지 못했습니다. 1차 통과만으로 등록할 수 없습니다.</p>
                ) : null}
              </>
            ) : modal.kind === "promoteConfirm" ? (
              <>
                <div className="modal-head">
                  <h3>전략 라이브러리 등록 확인</h3>
                  <button type="button" className="top-btn" onClick={onCloseModal}>
                    취소 (ESC)
                  </button>
                </div>
                <p style={{ margin: 0, color: "var(--ss-ink-2)", fontSize: 14.5, lineHeight: 1.58 }}>
                  &lsquo;
                  {cleanStrategyDisplayName(
                    modal.trial.readableName?.trim() || `합격 전략 #${modal.trial.iteration}`,
                  )}
                  &rsquo; 후보를 연구 라이브러리(미승인 초안)에 등록합니다. 모의매매 및 실전 실행에는 별도 검증과 소유자 승인이 필요합니다.
                </p>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <button type="button" className="btn btn-neutral btn-sm" onClick={onCloseModal}>
                    취소
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={registering}
                    onClick={() => onConfirmPromote(modal.trial)}
                  >
                    {registering ? "등록 중…" : "확인 진행"}
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
