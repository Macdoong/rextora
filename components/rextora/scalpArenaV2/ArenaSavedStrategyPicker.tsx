"use client";

import { useEffect, useState } from "react";

export type ArenaSavedSelection = { id: string; paramsHash: string; symbol: string; strategyHash?: string; version?: string };
type Option = { id: string; name: string; paramsHash: string; version: string | null; timeframe: string;
  strategyHash?: string | null;
  compatible: boolean; symbols: string[]; reason: string | null;
  parameters?: Array<{ key: string; label: string; unit: string; value: number | boolean }> };

async function readOptions(isolation: string, cursor?: string | null, signal?: AbortSignal) {
  const query = new URLSearchParams({ mode: "virtual", savedStrategyOptions: "1" });
  if (isolation) query.set("isolation", isolation);
  if (cursor) query.set("cursor", cursor);
  const response = await fetch(`/api/rextora/scalp-arena?${query}`, { signal, cache: "no-store" });
  if (response.status === 401 || response.status === 403) throw new Error("저장 전략 조회 권한을 확인하세요.");
  const result = await response.json() as { data?: { options?: Option[]; nextCursor?: string | null } };
  if (!response.ok || !Array.isArray(result.data?.options)) throw new Error("저장 전략 목록을 불러올 수 없습니다.");
  return { options: result.data.options, nextCursor: result.data.nextCursor ?? null };
}

export function ArenaSavedStrategyPicker({ isolation, production = false, saved, selection, locked, onMode, onSelection }: {
  isolation: string; saved: boolean; selection: ArenaSavedSelection | null; locked: boolean;
  production?: boolean;
  onMode: (saved: boolean) => void; onSelection: (value: ArenaSavedSelection | null) => void;
}) {
  const [options, setOptions] = useState<Option[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!saved) return;
    const controller = new AbortController();
    void readOptions(isolation, null, controller.signal).then((result) => {
      if (!controller.signal.aborted) { setOptions(result.options); setNextCursor(result.nextCursor); }
    }).catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "저장 전략 조회 실패"); });
    return () => controller.abort();
  }, [isolation, saved, retry]);
  const selected = options?.find((option) => option.id === selection?.id && option.paramsHash === selection.paramsHash);
  return <div className="arena-filters v2-practice-options" role="group" aria-label="전략 실행 설정">
    {!production ? <label>전략 실행 방식
      <select aria-label="전략 실행 방식" disabled={locked} value={saved ? "saved" : "existing"}
        onChange={(event) => { setOptions(null); setError(null); onSelection(null); onMode(event.target.value === "saved"); }}>
        <option value="existing">기존 Arena 방식</option><option value="saved">저장 전략 · 격리 가상 실행</option>
      </select>
    </label> : <strong>저장 전략 · 공개 시세 가상 실행</strong>}
    {saved ? <>
      {error ? <p role="alert">{error}</p> : options === null ? <p role="status">저장 전략 조회 중</p> : options.length === 0 && !nextCursor ? <p>현재 계정에 저장된 전략이 없습니다.</p> : null}
      {error ? <button type="button" onClick={() => { setError(null); setOptions(null); setNextCursor(null); setRetry((n) => n + 1); }}>목록 다시 조회</button> : null}
      {options && !nextCursor && options.length > 0 && !options.some((o) => o.compatible) ? <p>실행 가능한 1분 SAFE 전략이 없습니다.</p> : null}
      <label>저장 전략
        <select aria-label="저장 전략" disabled={locked || !options} value={selection?.id ?? ""} onChange={(event) => {
          const option = options?.find((item) => item.id === event.target.value && item.compatible);
          onSelection(option ? { id: option.id, paramsHash: option.paramsHash, symbol: option.symbols[0]!,
            ...(production && option.strategyHash && option.version ? { strategyHash: option.strategyHash, version: option.version } : {}) } : null);
        }}>
          <option value="">전략 선택</option>
          {options?.map((option) => <option key={option.id} value={option.id} disabled={!option.compatible}>
            {option.name} · {option.timeframe}{option.compatible ? "" : " · 지원 불가"}
          </option>)}
        </select>
      </label>
      {nextCursor ? <button type="button" disabled={loadingMore || locked} onClick={async () => {
        setLoadingMore(true); setError(null);
        try {
          const page = await readOptions(isolation, nextCursor);
          setOptions((old) => [...(old ?? []), ...page.options.filter((o) => !(old ?? []).some((p) => p.id === o.id))]);
          setNextCursor(page.nextCursor);
        } catch (cause) { setError(cause instanceof Error ? cause.message : "저장 전략 조회 실패"); }
        finally { setLoadingMore(false); }
      }}>다음 전략 불러오기</button> : null}
      {options?.filter((option) => !option.compatible).map((option) => <p key={option.id}>{option.name}: {option.reason}</p>)}
      {selected && selection ? <>
        <label>지원 종목<select aria-label="지원 종목" disabled={locked} value={selection.symbol}
          onChange={(event) => onSelection({ ...selection, symbol: event.target.value })}>
          {selected.symbols.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}
        </select></label>
        <p>전략 {selected.id} · 버전 {selected.version ?? "미기록"} · 설정 {selected.paramsHash}</p>
        <details style={{ flexBasis: "100%", minWidth: 0 }}><summary>실행 파라미터 보기</summary>
          <dl style={{ maxHeight: 260, overflowY: "auto", margin: "8px 0" }}>
            {selected.parameters?.map((p) => <div key={p.key} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "4px 0" }}>
              <dt>{p.label}</dt><dd style={{ margin: 0, overflowWrap: "anywhere", textAlign: "right" }}>{typeof p.value === "boolean" ? p.value ? "사용" : "미사용" : `${p.value} ${p.unit}`}</dd>
            </div>)}
          </dl>
        </details>
      </> : null}
    </> : null}
  </div>;
}
