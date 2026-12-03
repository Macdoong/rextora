"use client";

import { useState } from "react";

export function normalizeArenaV2Symbol(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function ArenaV2SymbolManager({
  open,
  symbols,
  lockedSymbols,
  maxSymbols,
  busy,
  onClose,
  onAdd,
  onRemove,
}: {
  open: boolean;
  symbols: string[];
  lockedSymbols: string[];
  maxSymbols: number;
  busy: boolean;
  onClose: () => void;
  onAdd: (symbol: string) => Promise<boolean>;
  onRemove: (symbol: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!open) return null;
  const normalized = normalizeArenaV2Symbol(draft);
  const valid = normalized.length >= 6 && normalized.length <= 20;
  const duplicate = symbols.includes(normalized);
  const atLimit = symbols.length >= maxSymbols;

  return <div className="v2-symbol-manager-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="v2-symbol-manager" role="dialog" aria-modal="true" aria-labelledby="v2-symbol-title">
      <header className="v2-symbol-manager-header">
        <div><span className="v2-eyebrow">MARKET WATCH</span><h2 id="v2-symbol-title">감시 종목 관리</h2></div>
        <button type="button" className="v2-button" disabled={busy} onClick={onClose}>닫기</button>
      </header>
      <p className="v2-symbol-manager-note">기존 Arena 시세 감시를 사용합니다. 최대 {maxSymbols}개까지 추가할 수 있으며, 실거래 주문은 보내지 않습니다.</p>
      <form className="v2-symbol-form" onSubmit={async (event) => {
        event.preventDefault();
        if (!valid || duplicate || atLimit || busy) return;
        setError(null);
        if (await onAdd(normalized)) setDraft("");
        else setError("종목 변경을 저장하지 못했습니다. 다시 확인해 주세요.");
      }}>
        <label className="v2-visually-hidden" htmlFor="v2-symbol-input">종목 코드</label>
        <input id="v2-symbol-input" aria-label="종목 추가" autoComplete="off" value={draft} maxLength={20} placeholder="예: LINKUSDT" onChange={(event) => { setDraft(event.target.value); setError(null); }} />
        <button className="v2-button v2-button-primary" type="submit" disabled={busy || atLimit || !valid || duplicate}>추가</button>
      </form>
      <p className="v2-symbol-count" aria-live="polite">{symbols.length} / {maxSymbols} 종목{atLimit ? " · 최대 개수에 도달했습니다" : ""}{duplicate ? " · 이미 등록된 종목입니다" : ""}</p>
      {error ? <p className="arena-v2-error" role="alert">{error}</p> : null}
      <ul className="v2-symbol-list" aria-label="감시 중인 종목">
        {symbols.map((symbol) => {
          const locked = lockedSymbols.includes(symbol);
          return <li key={symbol}>
            <span>{symbol}{locked ? <small> · 포지션 보유</small> : null}</span>
            <button type="button" aria-label={`${symbol} 감시 종목 제거`} title={locked ? "열린 포지션의 종목은 제거할 수 없습니다." : undefined} disabled={busy || symbols.length <= 1 || locked} onClick={async () => {
              setError(null);
              if (!await onRemove(symbol)) setError("종목 변경을 저장하지 못했습니다. 다시 확인해 주세요.");
            }}>제거</button>
          </li>;
        })}
      </ul>
      <p className="v2-symbol-manager-footnote">종목 변경은 현재 모의 세션에만 적용됩니다. 열린 포지션의 감시 종목은 제거할 수 없습니다.</p>
    </section>
  </div>;
}
