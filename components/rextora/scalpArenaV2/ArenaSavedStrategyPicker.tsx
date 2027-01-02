"use client";

import { useEffect, useState } from "react";

export type ArenaSavedSelection = { id: string; paramsHash: string; symbol: string };
type Option = { id: string; name: string; paramsHash: string; version: string | null; timeframe: string;
  compatible: boolean; symbols: string[]; reason: string | null;
  parameters?: Array<{ key: string; label: string; unit: string; value: number | boolean }> };

export function ArenaSavedStrategyPicker({ isolation, saved, selection, locked, onMode, onSelection }: {
  isolation: string; saved: boolean; selection: ArenaSavedSelection | null; locked: boolean;
  onMode: (saved: boolean) => void; onSelection: (value: ArenaSavedSelection | null) => void;
}) {
  const [options, setOptions] = useState<Option[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!saved) return;
    const controller = new AbortController();
    void fetch(`/api/rextora/scalp-arena?mode=virtual&savedStrategyOptions=1&isolation=${encodeURIComponent(isolation)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json() as { data?: { options?: Option[] } };
        if (!response.ok || !Array.isArray(result.data?.options)) throw new Error("저장 전략 목록을 불러올 수 없습니다.");
        if (!controller.signal.aborted) setOptions(result.data.options);
      }).catch(() => { if (!controller.signal.aborted) setError("저장 전략 목록을 불러올 수 없습니다."); });
    return () => controller.abort();
  }, [isolation, saved]);
  const selected = options?.find((option) => option.id === selection?.id && option.paramsHash === selection.paramsHash);
  return <div className="arena-filters v2-practice-options" role="group" aria-label="전략 실행 설정">
    <label>전략 실행 방식
      <select aria-label="전략 실행 방식" disabled={locked} value={saved ? "saved" : "existing"}
        onChange={(event) => { setOptions(null); setError(null); onSelection(null); onMode(event.target.value === "saved"); }}>
        <option value="existing">기존 Arena 방식</option><option value="saved">저장 전략 · 격리 가상 실행</option>
      </select>
    </label>
    {saved ? <>
      {error ? <p role="alert">{error}</p> : options === null ? <p role="status">저장 전략 조회 중</p> : options.length === 0 ? <p>현재 계정에 저장된 전략이 없습니다.</p> : null}
      <label>저장 전략
        <select aria-label="저장 전략" disabled={locked || !options} value={selection?.id ?? ""} onChange={(event) => {
          const option = options?.find((item) => item.id === event.target.value && item.compatible);
          onSelection(option ? { id: option.id, paramsHash: option.paramsHash, symbol: option.symbols[0]! } : null);
        }}>
          <option value="">전략 선택</option>
          {options?.map((option) => <option key={option.id} value={option.id} disabled={!option.compatible}>
            {option.name} · {option.timeframe}{option.compatible ? "" : " · 지원 불가"}
          </option>)}
        </select>
      </label>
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
