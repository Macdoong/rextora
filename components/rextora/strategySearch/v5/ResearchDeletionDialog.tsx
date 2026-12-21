"use client";

import { useEffect, useRef, useState } from "react";
import { deleteStrategySearchJob } from "../apiClient";

type Impact = {
  targetId: string;
  classification: "deletable" | "archive_only" | "protected";
  reasonsKo: string[];
  trialCount: number;
  top10Count: number;
  registeredStrategyRefs: string[];
  backtestRefs: string[];
  paperRefs: string[];
  liveRefs: string[];
  bytesToRemove: number;
};

/** A fresh server preview is required for each opening; the DELETE route rechecks safety. */
export function ResearchDeletionDialog({ jobId, title, onClose, onDeleted }: {
  jobId: string;
  title: string;
  onClose: () => void;
  onDeleted: (warning?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => { el?.close(); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/rextora/strategy-search/${encodeURIComponent(jobId)}/deletion-impact`, {
      cache: "no-store", signal: controller.signal,
    }).then(async (res) => {
      const body = await res.json();
      if (!res.ok || !body.ok || body.data?.targetId !== jobId ||
          !["deletable", "archive_only", "protected"].includes(body.data?.classification)) {
        throw new Error("삭제 영향을 확인하지 못했습니다.");
      }
      if (!controller.signal.aborted) setImpact(body.data as Impact);
    }).catch(() => {
      if (!controller.signal.aborted) setError("삭제 영향을 확인하지 못했습니다. 닫고 다시 시도하세요.");
    });
    return () => controller.abort();
  }, [jobId]);

  async function remove() {
    if (!confirmed || impact?.classification !== "deletable" || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await deleteStrategySearchJob(jobId);
      onDeleted(result.auditStatus === "completion_pending" ? result.auditWarningKo ?? "감사 기록 확인이 필요합니다." : undefined);
    } catch {
      // A failed response may follow a completed deletion. Reopen to obtain a new preview.
      setImpact(null);
      setConfirmed(false);
      setError("삭제 결과를 확인하지 못했습니다. 기록을 새로고침하여 상태를 확인하세요.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="ss-deletion-dialog" aria-labelledby="ss-deletion-title"
    onCancel={(event) => { event.preventDefault(); if (!submitting.current) onClose(); }}
    onKeyDown={(event) => event.stopPropagation()}>
    <h2 id="ss-deletion-title">탐색 삭제 영향 확인</h2>
    <p>{title}</p>
    {!impact && !error ? <p role="status">삭제 영향을 확인하고 있습니다.</p> : null}
    {impact ? <>
      <p>{impact.reasonsKo.join(" ")}</p>
      <dl><dt>평가 기록</dt><dd>{impact.trialCount}</dd><dt>상위 후보</dt><dd>{impact.top10Count}</dd>
        <dt>연결된 전략 / 백테스트 / 모의 / 실전</dt>
        <dd>{impact.registeredStrategyRefs.length} / {impact.backtestRefs.length} / {impact.paperRefs.length} / {impact.liveRefs.length}</dd>
        <dt>예상 삭제 크기</dt><dd>{impact.bytesToRemove.toLocaleString()} B</dd></dl>
      {impact.classification === "deletable" ? <label>
        <input type="checkbox" checked={confirmed} disabled={busy} onChange={(e) => setConfirmed(e.target.checked)} />
        {" "}영구 삭제는 되돌릴 수 없음을 확인했습니다.
      </label> : <p>현재 작업은 영구 삭제할 수 없습니다.</p>}
    </> : null}
    {error ? <p role="alert">{error}</p> : null}
    <div className="ss-deletion-actions">
      <button type="button" className="btn btn-neutral btn-sm" disabled={busy} onClick={onClose}>닫기</button>
      <button type="button" className="btn btn-stop btn-sm" disabled={busy || !confirmed || impact?.classification !== "deletable"} onClick={() => void remove()}>영구 삭제</button>
    </div>
  </dialog>;
}
