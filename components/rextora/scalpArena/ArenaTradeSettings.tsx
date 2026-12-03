"use client";

import { useEffect, useRef, useState } from "react";
import {
  ARENA_DEFAULT_BREAKEVEN_PCT,
  ARENA_DEFAULT_LEVERAGE,
  ARENA_DEFAULT_MARGIN,
  ARENA_DEFAULT_SL_RETURN_PCT,
  ARENA_DEFAULT_TP_RETURN_PCT,
  ARENA_DEFAULT_TRAIL_ACTIVATION_PCT,
} from "@/src/lib/rextora/scalpArena/constants";
import { tradeFee } from "@/src/lib/rextora/scalpArena/money";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { ExitBasis } from "@/src/lib/rextora/scalpArena/types";

type Session = ArenaView["session"];

interface Draft {
  orderMargin: number;
  leverage: number;
  tpBasis: ExitBasis;
  tpReturnPct: number;
  slBasis: ExitBasis;
  slReturnPct: number;
  breakevenTriggerPct: number;
  trailActivationPct: number;
  trailGapPct: number;
  maxHoldMin: number;
  maxLoss: number;
  maxMargin: number;
  maxLeverage: number;
  maxPositions: number;
  maxExposure: number;
  dailyLoss: number;
  maxDrawdown: number;
  paused: boolean;
}

function fromSession(session: Session): Draft {
  return {
    orderMargin: session.orderMargin,
    leverage: session.leverage,
    tpBasis: session.tpBasis,
    tpReturnPct: session.tpReturnPct,
    slBasis: session.slBasis,
    slReturnPct: session.slReturnPct,
    breakevenTriggerPct: session.breakevenTriggerPct,
    trailActivationPct: session.trailActivationPct,
    trailGapPct: session.trailGapPct ?? 0,
    maxHoldMin: session.maxHoldMs == null ? 0 : Math.round(session.maxHoldMs / 60_000),
    maxLoss: session.risk.maxLossPerTradeUsdt,
    maxMargin: session.risk.maxMarginUsdt,
    maxLeverage: session.risk.maxLeverage,
    maxPositions: session.risk.maxPositions,
    maxExposure: session.risk.maxExposureUsdt,
    dailyLoss: session.risk.dailyLossLimitUsdt,
    maxDrawdown: session.risk.maxDrawdownPct,
    paused: session.risk.entriesPaused,
  };
}

function defaults(session: Session): Draft {
  return {
    ...fromSession(session),
    orderMargin: ARENA_DEFAULT_MARGIN,
    leverage: ARENA_DEFAULT_LEVERAGE,
    tpReturnPct: ARENA_DEFAULT_TP_RETURN_PCT,
    slReturnPct: ARENA_DEFAULT_SL_RETURN_PCT,
    breakevenTriggerPct: ARENA_DEFAULT_BREAKEVEN_PCT,
    trailActivationPct: ARENA_DEFAULT_TRAIL_ACTIVATION_PCT,
    trailGapPct: 0.35,
    tpBasis: "margin",
    slBasis: "margin",
  };
}

export function ArenaTradeSettings({
  session,
  openToken,
  onConfigure,
  onCancel,
}: {
  session: Session;
  openToken: number;
  onConfigure: (body: Record<string, unknown>) => void;
  onCancel?: () => void;
}) {
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const [draft, setDraft] = useState<Draft>(() => fromSession(session));
  useEffect(() => {
    setDraft(fromSession(sessionRef.current));
  }, [openToken]);
  const notional = draft.orderMargin > 0 && draft.leverage > 0 ? draft.orderMargin * draft.leverage : 0;
  const entryFee = tradeFee(notional, session.fee.rate);
  const setNumber = (key: keyof Draft, value: string) => {
    setDraft((current) => ({ ...current, [key]: Number(value) }));
  };
  return (
    <form
      className="arena-settings arena-material"
      data-testid="scalp-trade-settings"
      onSubmit={(event) => {
        event.preventDefault();
        onConfigure({
          action: "configure",
          orderMargin: draft.orderMargin,
          leverage: draft.leverage,
          tpReturnPct: draft.tpReturnPct,
          slReturnPct: draft.slReturnPct,
          breakevenTriggerPct: draft.breakevenTriggerPct,
          trailGapPct: draft.trailGapPct,
          trailActivationPct: draft.trailActivationPct,
          tpBasis: draft.tpBasis,
          slBasis: draft.slBasis,
          maxHoldMs: draft.maxHoldMin > 0 ? draft.maxHoldMin * 60_000 : null,
          risk: {
            maxLossPerTradeUsdt: draft.maxLoss,
            maxMarginUsdt: draft.maxMargin,
            maxLeverage: draft.maxLeverage,
            maxPositions: draft.maxPositions,
            maxExposureUsdt: draft.maxExposure,
            dailyLossLimitUsdt: draft.dailyLoss,
            maxDrawdownPct: draft.maxDrawdown,
            entriesPaused: draft.paused,
          },
        });
      }}
    >
      <p className="arena-note">저장한 값은 다음 진입부터 적용됩니다. 이미 열린 포지션의 익절·손절·증거금은 바꾸지 않습니다.</p>
      <p>시작 가상 잔액 {session.startingBalance.toLocaleString("ko-KR")} USDT. 이 세션의 시작 잔액은 여기서 바꾸지 않습니다.</p>
      <label>주문 증거금
        <input name="orderMargin" type="number" value={draft.orderMargin} onChange={(event) => setNumber("orderMargin", event.target.value)} />
      </label>
      <label>레버리지
        <input name="leverage" type="number" value={draft.leverage} onChange={(event) => setNumber("leverage", event.target.value)} />
      </label>
      <p data-testid="scalp-notional">포지션 명목 금액 {notional.toLocaleString("ko-KR")} USDT. 증거금에 레버리지를 곱한 값입니다.</p>
      <label>익절 기준
        <select name="tpBasis" value={draft.tpBasis} onChange={(event) => setDraft((current) => ({ ...current, tpBasis: event.target.value as ExitBasis }))}>
          <option value="margin">증거금 수익률</option>
          <option value="price">가격 변화</option>
        </select>
      </label>
      <label>익절 수치 %<input name="tpReturnPct" type="number" step="0.1" value={draft.tpReturnPct} onChange={(event) => setNumber("tpReturnPct", event.target.value)} /></label>
      <label>손절 기준
        <select name="slBasis" value={draft.slBasis} onChange={(event) => setDraft((current) => ({ ...current, slBasis: event.target.value as ExitBasis }))}>
          <option value="margin">증거금 손실률</option>
          <option value="price">가격 변화</option>
        </select>
      </label>
      <label>손절 수치 %<input name="slReturnPct" type="number" step="0.1" value={draft.slReturnPct} onChange={(event) => setNumber("slReturnPct", event.target.value)} /></label>
      <p>증거금 기준은 레버리지를 반영한 증거금 대비 손익입니다. 가격 기준은 진입가 대비 가격 변화입니다. 둘은 같은 퍼센트가 아닙니다.</p>
      <label>본전 보호 시작 %<input name="breakevenTriggerPct" type="number" step="0.1" value={draft.breakevenTriggerPct} onChange={(event) => setNumber("breakevenTriggerPct", event.target.value)} /></label>
      <label>추적 손절 시작 %<input name="trailActivationPct" type="number" step="0.1" value={draft.trailActivationPct} onChange={(event) => setNumber("trailActivationPct", event.target.value)} /></label>
      <label>추적 간격 %<input name="trailGapPct" type="number" step="0.05" value={draft.trailGapPct} onChange={(event) => setNumber("trailGapPct", event.target.value)} /></label>
      <label>최대 보유 분<input name="maxHoldMin" type="number" value={draft.maxHoldMin} onChange={(event) => setNumber("maxHoldMin", event.target.value)} /></label>
      <label>최대 동시 보유<input name="maxPositions" type="number" value={draft.maxPositions} onChange={(event) => setNumber("maxPositions", event.target.value)} /></label>
      <label>거래당 허용 손실<input name="maxLoss" type="number" value={draft.maxLoss} onChange={(event) => setNumber("maxLoss", event.target.value)} /></label>
      <label>최대 주문 금액<input name="maxMargin" type="number" value={draft.maxMargin} onChange={(event) => setNumber("maxMargin", event.target.value)} /></label>
      <label>최대 레버리지<input name="maxLeverage" type="number" value={draft.maxLeverage} onChange={(event) => setNumber("maxLeverage", event.target.value)} /></label>
      <label>노출 한도<input name="maxExposure" type="number" value={draft.maxExposure} onChange={(event) => setNumber("maxExposure", event.target.value)} /></label>
      <label>하루 손실 한도<input name="dailyLoss" type="number" value={draft.dailyLoss} onChange={(event) => setNumber("dailyLoss", event.target.value)} /></label>
      <label>최대 낙폭 %<input name="maxDrawdown" type="number" value={draft.maxDrawdown} onChange={(event) => setNumber("maxDrawdown", event.target.value)} /></label>
      <label><input name="paused" type="checkbox" checked={draft.paused} onChange={(event) => setDraft((current) => ({ ...current, paused: event.target.checked }))} /> 신규 진입 일시 중지</label>
      <p data-testid="scalp-fee-estimate">{session.fee.label} 예상 진입 수수료 {entryFee.toFixed(4)} USDT, 같은 명목의 청산 수수료까지 { (entryFee * 2).toFixed(4) } USDT.</p>
      <div className="arena-inline">
        <button type="submit">저장</button>
        <button type="button" onClick={() => setDraft(defaults(session))}>기본값</button>
        {onCancel ? <button type="button" onClick={onCancel}>취소</button> : null}
      </div>
    </form>
  );
}
