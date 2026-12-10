"use client";

import { useEffect, useRef, useState } from "react";
import { tradeFee } from "@/src/lib/rextora/scalpArena/money";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { ExitBasis } from "@/src/lib/rextora/scalpArena/types";
import { ARENA_ASSUMED_TAKER_FEE } from "@/src/lib/rextora/scalpArena/constants";
import { defaultArenaTradeConfiguration, type ArenaTradeConfiguration } from "@/src/lib/rextora/scalpArena/arenaSettings";
import type { ArenaMode } from "@/src/lib/rextora/scalpArena/types";

type Session = ArenaView["session"];

interface Draft {
  startingBalance: number;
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
  paperExecutionLatencyMs: number;
}

function fromSession(session: Session): Draft {
  return {
    startingBalance: session.startingBalance,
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
    paperExecutionLatencyMs: session.paperExecutionLatencyMs ?? 0,
  };
}

function fromConfiguration(config: ArenaTradeConfiguration): Draft {
  return {
    startingBalance: config.startingBalance,
    orderMargin: config.orderMargin,
    leverage: config.leverage,
    tpBasis: config.tpBasis,
    tpReturnPct: config.tpReturnPct,
    slBasis: config.slBasis,
    slReturnPct: config.slReturnPct,
    breakevenTriggerPct: config.breakevenTriggerPct,
    trailActivationPct: config.trailActivationPct,
    trailGapPct: config.trailGapPct ?? 0,
    maxHoldMin: config.maxHoldMs == null ? 0 : Math.round(config.maxHoldMs / 60_000),
    maxLoss: config.risk.maxLossPerTradeUsdt,
    maxMargin: config.risk.maxMarginUsdt,
    maxLeverage: config.risk.maxLeverage,
    maxPositions: config.risk.maxPositions,
    maxExposure: config.risk.maxExposureUsdt,
    dailyLoss: config.risk.dailyLossLimitUsdt,
    maxDrawdown: config.risk.maxDrawdownPct,
    paused: config.risk.entriesPaused,
    paperExecutionLatencyMs: config.paperExecutionLatencyMs,
  };
}

export function ArenaTradeSettings({
  session,
  openToken,
  onConfigure,
  onCancel,
  configurationMode,
  initialConfiguration,
  expectedSettingsRevision,
  scope = "session",
}: {
  session: Session | null;
  openToken: number;
  onConfigure: (body: Record<string, unknown>) => unknown | Promise<unknown>;
  onCancel?: () => void;
  configurationMode?: ArenaMode;
  initialConfiguration?: ArenaTradeConfiguration;
  expectedSettingsRevision?: number;
  scope?: "session" | "defaults";
}) {
  const sessionRef = useRef(session);
  const initialRef = useRef(initialConfiguration ?? defaultArenaTradeConfiguration());
  useEffect(() => {
    sessionRef.current = session;
    if (initialConfiguration) initialRef.current = initialConfiguration;
  }, [initialConfiguration, session]);
  const [draft, setDraft] = useState<Draft>(() => session ? fromSession(session) : fromConfiguration(initialConfiguration ?? defaultArenaTradeConfiguration()));
  const mode = session?.mode ?? configurationMode ?? "live_paper";
  const feeRate = session?.fee.rate ?? ARENA_ASSUMED_TAKER_FEE;
  const [save, setSave] = useState<{ state: "idle" | "dirty" | "saving" | "saved" | "failed"; error?: string }>({ state: "idle" });
  useEffect(() => {
    // A background refresh can advance the settings revision while the owner is editing.
    // Never replace an unsaved or failed draft with the previously persisted snapshot.
    if (save.state === "dirty" || save.state === "saving" || save.state === "failed") return;
    const current = sessionRef.current;
    setDraft(current ? fromSession(current) : fromConfiguration(initialRef.current));
  }, [openToken, save.state, session?.id]);
  const notional = draft.orderMargin > 0 && draft.leverage > 0 ? draft.orderMargin * draft.leverage : 0;
  const entryFee = tradeFee(notional, feeRate);
  const setNumber = (key: keyof Draft, value: string) => {
    setDraft((current) => ({ ...current, [key]: Number(value) }));
  };
  return (
    <form
      className="arena-settings arena-material"
      data-testid="scalp-trade-settings"
      onChange={() => setSave({ state: "dirty" })}
      onSubmit={async (event) => {
        event.preventDefault();
        if (save.state === "saving") return;
        setSave({ state: "saving" });
        try {
        const result = onConfigure({
          action: scope === "defaults" ? "save-defaults" : "configure",
          ...(scope === "defaults" ? { expectedSettingsRevision, startingBalance: draft.startingBalance } : {}),
          orderMargin: draft.orderMargin,
          leverage: draft.leverage,
          tpReturnPct: draft.tpReturnPct,
          slReturnPct: draft.slReturnPct,
          breakevenTriggerPct: draft.breakevenTriggerPct,
          trailGapPct: draft.trailGapPct > 0 ? draft.trailGapPct : null,
          trailActivationPct: draft.trailActivationPct,
          tpBasis: draft.tpBasis,
          slBasis: draft.slBasis,
          maxHoldMs: draft.maxHoldMin > 0 ? draft.maxHoldMin * 60_000 : null,
          ...(mode === "live_paper" ? { paperExecutionLatencyMs: draft.paperExecutionLatencyMs } : {}),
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
        if (result === undefined) { setSave({ state: "idle" }); return; }
        const confirmed = await result;
        if (confirmed === false || (confirmed && typeof confirmed === "object" && "ok" in confirmed && (confirmed as { ok?: unknown }).ok !== true)) {
          throw new Error(confirmed && typeof confirmed === "object" && "message" in confirmed ? String((confirmed as { message?: unknown }).message) : "서버가 저장을 확인하지 않았습니다.");
        }
        setSave({ state: "saved" });
        } catch (error) {
          setSave({ state: "failed", error: error instanceof Error ? error.message : String(error) });
        }
      }}
    >
      <fieldset disabled={save.state === "saving"} style={{ display: "contents" }}>
      <p className="arena-note">{scope === "defaults" ? "저장된 값은 선택한 Paper 종류의 다음 새 세션에 적용됩니다. 기존 세션·거래 기록은 변경하지 않습니다." : "저장한 값은 현재 세션의 다음 진입부터 적용됩니다. 이미 열린 포지션의 증거금과 보호 가격은 바꾸지 않습니다."}</p>
      {scope === "defaults" ? <label>새 세션 시작 가상 잔액 (USDT)
        <input name="startingBalance" type="number" min="1" max="100000000" step="1" value={draft.startingBalance} onChange={(event) => setNumber("startingBalance", event.target.value)} />
      </label> : <p>시작 가상 잔액 {draft.startingBalance.toLocaleString("ko-KR")} USDT. 기존 세션의 시작 잔액과 과거 손익은 바뀌지 않습니다.</p>}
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
      <label>최대 보유 분 (0이면 제한 없음)<input name="maxHoldMin" type="number" min="0" max="43200" step="1" value={draft.maxHoldMin} onChange={(event) => setNumber("maxHoldMin", event.target.value)} /></label>
      {mode === "live_paper" ? <>
        <label>Paper 체결 지연 가정 (ms)
          <input name="paperExecutionLatencyMs" type="number" min="0" max="5000" step="100" value={draft.paperExecutionLatencyMs} onChange={(event) => setNumber("paperExecutionLatencyMs", event.target.value)} />
        </label>
        <p>0–5000ms 범위의 시뮬레이션 가정입니다. 실제 거래소 지연 측정값이 아닙니다. 체결 시각에 이용 가능한 Binance 공개 호가가 없으면 주문을 취소합니다.</p>
      </> : null}
      <label>최대 동시 보유<input name="maxPositions" type="number" value={draft.maxPositions} onChange={(event) => setNumber("maxPositions", event.target.value)} /></label>
      <label>거래당 허용 손실<input name="maxLoss" type="number" value={draft.maxLoss} onChange={(event) => setNumber("maxLoss", event.target.value)} /></label>
      <label>최대 주문 금액<input name="maxMargin" type="number" value={draft.maxMargin} onChange={(event) => setNumber("maxMargin", event.target.value)} /></label>
      <label>최대 레버리지<input name="maxLeverage" type="number" value={draft.maxLeverage} onChange={(event) => setNumber("maxLeverage", event.target.value)} /></label>
      <label>노출 한도<input name="maxExposure" type="number" value={draft.maxExposure} onChange={(event) => setNumber("maxExposure", event.target.value)} /></label>
      <label>하루 손실 한도<input name="dailyLoss" type="number" value={draft.dailyLoss} onChange={(event) => setNumber("dailyLoss", event.target.value)} /></label>
      <label>최대 낙폭 %<input name="maxDrawdown" type="number" value={draft.maxDrawdown} onChange={(event) => setNumber("maxDrawdown", event.target.value)} /></label>
      <label><input name="paused" type="checkbox" checked={draft.paused} onChange={(event) => setDraft((current) => ({ ...current, paused: event.target.checked }))} /> 신규 진입 일시 중지</label>
      <p data-testid="scalp-fee-estimate">{session?.fee.label ?? "기본 Paper 가정 수수료"} 예상 진입 수수료 {entryFee.toFixed(4)} USDT, 같은 명목의 청산 수수료까지 { (entryFee * 2).toFixed(4) } USDT.</p>
      <div className="arena-inline">
        <button type="submit">저장</button>
        <button type="button" onClick={() => { setDraft(scope === "defaults" ? fromConfiguration(initialRef.current) : session ? fromSession(session) : fromConfiguration(defaultArenaTradeConfiguration())); setSave({ state: "dirty" }); }}>저장값 복원</button>
        {onCancel ? <button type="button" onClick={onCancel}>취소</button> : null}
      </div>
      </fieldset>
      <p role={save.state === "failed" ? "alert" : "status"}>{save.state === "dirty" ? "저장하지 않은 변경사항" : save.state === "saving" ? "저장 중" : save.state === "saved" ? scope === "defaults" ? "저장 완료 · 다음 새 세션부터 적용" : "저장 완료 · 현재 세션의 다음 진입부터 적용" : save.state === "failed" ? `저장 실패 · ${save.error}` : ""}</p>
    </form>
  );
}
