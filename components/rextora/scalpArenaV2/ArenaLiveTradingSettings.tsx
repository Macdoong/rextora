"use client";

import { useEffect, useMemo, useState } from "react";
import type { ArenaLivePreferences } from "@/src/lib/rextora/scalpArena/arenaSettings";
import { calculateArenaOrderFeasibility } from "@/src/lib/rextora/scalpArena/orderFeasibility";
import type { MarketOrderConstraints } from "@/src/lib/rextora/scalpArena/orderFeasibility";
import Link from "next/link";

type LeverageState = {
  ok: boolean; symbol: string; currentExchangeLeverage: number | null;
  effectivePositionLeverage?: number | null;
  positionRiskAvailable?: boolean;
  accountTradingCapability?: boolean | null;
  multiAssetsMargin?: boolean | null;
  positionMode?: "hedge" | "one-way" | null;
  apiOrderPermission?: "enabled" | "disabled" | "authentication_failed" | "unverified";
  apiOrderPermissionFailure?: "authentication" | "unavailable";
  actualOrderExecutionVerified?: false;
  currentMarginType: "ISOLATED" | "CROSSED" | null; bracketOneMaximum: number | null;
  configuredMaximum: number; message: string; observedAt: string | null;
};
type Payload = {
  revision: number; updatedAt: string; preferences: ArenaLivePreferences;
  effective: {
    fixedOrderUsdt: number; positionSizePct: number; requestedLeverage: number; marginType: string;
    takeProfitPct: number; stopLossPct: number; risk: { maxPositionNotionalUsdt: number; maxPositionSizePct: number };
  };
  authorization: { liveAllowed: boolean; riskSettingsConfirmed: boolean; configuredGlobalMaxLeverage: number };
};
type FeasibilityPayload = {
  symbol: string;
  account: { status: string; availableBalance: number | null; unit: "USD" | "USDT" | null; observedAt: string | null; message: string };
  market: { source: string; referencePrice: number | null; observedAt: string | null; markPrice: number | null; markObservedAt: string | null; markSource: string };
  exchangeRules: (MarketOrderConstraints & { source: string; orderType: "MARKET"; priceFilter: { minimumPrice: number; maximumPrice: number; tickSize: number } | null }) | null;
  globalRiskCeilings: { maxPositionNotionalUsdt: number; maxPositionSizePct: number };
  assumptions: string[];
  actualOrderExecutionVerified: false;
};
type EntryReadinessPayload = {
  newExposurePermitted: boolean;
  newExposureBlockReasons: string[];
  configurationReadiness?: {
    requestedLeverage: number | null; exchangeLeverage: number | null; globalLeverageMaximum: number | null;
    exchangeSymbolMaximum: number | null; requestedMarginType: "ISOLATED" | "CROSSED" | null;
    exchangeMarginType: "ISOLATED" | "CROSSED" | null; leverageMatches: boolean | null; marginMatches: boolean | null;
    newExposurePermitted: boolean; newExposureBlockReasons: string[]; observedAt: string | null;
  };
};

function liveSettingsUrl(): string {
  const isolation = new URLSearchParams(window.location.search).get("isolation");
  return `/api/rextora/scalp-arena/live-settings${isolation ? `?isolation=${encodeURIComponent(isolation)}` : ""}`;
}

function orderFeasibilityUrl(symbol: string): string {
  const isolation = new URLSearchParams(window.location.search).get("isolation");
  const params = new URLSearchParams({ symbol });
  if (isolation) params.set("isolation", isolation);
  return `/api/rextora/scalp-arena/order-feasibility?${params.toString()}`;
}

function liveAccountReadinessUrl(symbol: string): string {
  return `/api/rextora/scalp-arena/live-account?readOnly=true&symbol=${encodeURIComponent(symbol)}`;
}

export function ArenaLiveTradingSettings() {
  const [saved, setSaved] = useState<Payload | null>(null);
  const [draft, setDraft] = useState<ArenaLivePreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [symbol, setSymbol] = useState("BTCUSDT");
  const [leverageInfo, setLeverageInfo] = useState<LeverageState | null>(null);
  const [feasibility, setFeasibility] = useState<FeasibilityPayload | null>(null);
  const [entryReadiness, setEntryReadiness] = useState<EntryReadinessPayload | null>(null);
  const [exchangeConfirmation, setExchangeConfirmation] = useState("");
  const [exchangeBusy, setExchangeBusy] = useState(false);

  async function refresh() {
    setLoading(true); setError(null);
    try {
      const response = await fetch(liveSettingsUrl(), { cache: "no-store" });
      const json = await response.json() as { data?: Payload; error?: string };
      if (!response.ok || !json.data?.preferences) throw new Error(json.error ?? "Arena Live 설정을 불러오지 못했습니다.");
      setSaved(json.data); setDraft(json.data.preferences);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "설정 조회 실패"); }
    finally { setLoading(false); }
  }
  useEffect(() => { const timer = window.setTimeout(() => void refresh(), 0); return () => window.clearTimeout(timer); }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      fetch(`/api/rextora/scalp-arena/live-leverage?symbol=${encodeURIComponent(symbol)}`, { cache: "no-store" }),
      fetch(liveAccountReadinessUrl(symbol), { cache: "no-store" }),
    ]).then(async ([leverageResponse, readinessResponse]) => {
      const [leverageJson, readinessJson] = await Promise.all([
        leverageResponse.json() as Promise<{ data?: LeverageState; error?: string }>,
        readinessResponse.json() as Promise<{ data?: EntryReadinessPayload; error?: string }>,
      ]);
      if (!leverageResponse.ok || !leverageJson.data) throw new Error(leverageJson.error ?? "읽기 전용 Binance 레버리지 조회 실패");
      if (alive) {
        setLeverageInfo(leverageJson.data);
        setEntryReadiness(readinessResponse.ok ? readinessJson.data ?? null : null);
      }
    }).catch((cause) => { if (alive) {
      setLeverageInfo({ ok: false, symbol, currentExchangeLeverage: null, currentMarginType: null, bracketOneMaximum: null, configuredMaximum: 0, message: cause instanceof Error ? cause.message : "조회 실패", observedAt: null });
      setEntryReadiness(null);
    } });
    return () => { alive = false; };
  }, [symbol]);

  useEffect(() => {
    let alive = true;
    void fetch(orderFeasibilityUrl(symbol), { cache: "no-store" })
      .then(async (response) => {
        const json = await response.json() as { data?: FeasibilityPayload; error?: string };
        if (!response.ok || !json.data) throw new Error(json.error ?? "주문 가능 크기 조회 실패");
        if (alive) setFeasibility(json.data);
      })
      .catch(() => { if (alive) setFeasibility(null); });
    return () => { alive = false; };
  }, [symbol]);

  const update = <K extends keyof ArenaLivePreferences>(key: K, value: ArenaLivePreferences[K]) => {
    setDraft((current) => current ? { ...current, [key]: value } : current); setStatus(null); setError(null);
  };
  const dirty = Boolean(saved && draft && JSON.stringify(saved.preferences) !== JSON.stringify(draft));
  const currentFeasibility = feasibility?.symbol === symbol ? feasibility : null;
  const feasibilityResult = useMemo(() => {
    if (!draft || !currentFeasibility) return null;
    return calculateArenaOrderFeasibility({
      orderSizeMode: draft.positionSizeMode,
      fixedOrderNotional: draft.fixedOrderUsdt,
      orderSizePercent: draft.positionSizePct,
      availableBalance: currentFeasibility.account.availableBalance,
      maxPositionNotional: Math.min(draft.maxPositionNotionalUsdt, currentFeasibility.globalRiskCeilings.maxPositionNotionalUsdt),
      maxPositionBalancePercent: Math.min(draft.maxPositionSizePct, currentFeasibility.globalRiskCeilings.maxPositionSizePct),
      requestedLeverage: draft.requestedLeverage,
      referencePrice: currentFeasibility.market.referencePrice,
      markPrice: currentFeasibility.market.markPrice,
      constraints: currentFeasibility.exchangeRules,
    });
  }, [draft, currentFeasibility]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saved || !draft || busy) return;
    setBusy(true); setError(null); setStatus(null);
    try {
      const response = await fetch(liveSettingsUrl(), {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision: saved.revision, preferences: draft }),
      });
      const json = await response.json() as { data?: { revision: number; updatedAt: string; preferences: ArenaLivePreferences; applicability: string }; issues?: string[]; error?: string };
      if (!response.ok || !json.data) throw new Error(json.error ?? json.issues?.join(" · ") ?? "저장 확인 실패");
      await refresh(); setStatus("Arena 전용 Live 설정 저장 완료 · 다음 신규 진입부터 적용 · 열린 포지션과 공용 설정은 변경하지 않았습니다.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "저장 실패"); }
    finally { setBusy(false); }
  }

  async function applyExchangeConfiguration(kind: "leverage" | "margin") {
    if (!saved || !draft || !leverageInfo?.ok || exchangeBusy) return;
    if (kind === "margin" && leverageInfo.multiAssetsMargin === true && draft.marginType === "ISOLATED") {
      setError("Multi-Assets 모드에서는 CROSSED(교차)만 사용할 수 있습니다. ISOLATED(격리)는 Binance 계정이 Single-Asset 모드일 때만 적용할 수 있습니다."); return;
    }
    const expected = kind === "leverage" ? `레버리지 변경 ${symbol} ${draft.requestedLeverage}배` : `증거금 방식 변경 ${symbol} ${draft.marginType}`;
    if (exchangeConfirmation !== expected) { setError(`별도 거래소 변경 확인 문구를 입력하세요: ${expected}`); return; }
    setExchangeBusy(true); setError(null); setStatus(null);
    try {
      const response = await fetch("/api/rextora/scalp-arena/live-session", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: kind === "leverage" ? "change-leverage" : "change-margin-type", actionId: globalThis.crypto.randomUUID(), symbol,
          ...(kind === "leverage" ? { leverage: draft.requestedLeverage, confirmationText: expected, confirmLeverageChange: true } : { marginType: draft.marginType, confirmationText: expected, confirmMarginTypeChange: true }) }),
      });
      const json = await response.json() as { data?: { confirmed?: boolean; message?: string }; error?: string };
      if (!response.ok || json.data?.confirmed !== true) throw new Error(json.error ?? json.data?.message ?? "거래소 확인 실패");
      setStatus(`Binance에서 ${kind === "leverage" ? `${draft.requestedLeverage}x 레버리지` : draft.marginType} 상태를 확인했습니다.`); setExchangeConfirmation("");
      const [next, readinessResponse] = await Promise.all([
        fetch(`/api/rextora/scalp-arena/live-leverage?symbol=${encodeURIComponent(symbol)}`, { cache: "no-store" }),
        fetch(liveAccountReadinessUrl(symbol), { cache: "no-store" }),
      ]);
      const [value, readinessValue] = await Promise.all([
        next.json() as Promise<{ data?: LeverageState }>,
        readinessResponse.json() as Promise<{ data?: EntryReadinessPayload }>,
      ]);
      if (next.ok && value.data) setLeverageInfo(value.data);
      setEntryReadiness(readinessResponse.ok ? readinessValue.data ?? null : null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "거래소 적용 실패"); }
    finally { setExchangeBusy(false); }
  }

  if (loading) return <section className="arena-live-settings" aria-busy="true"><h2>Arena Live 거래 설정</h2><p>저장된 설정 확인 중…</p></section>;
  if (!saved || !draft) return <section className="arena-live-settings"><h2>Arena Live 거래 설정</h2><p role="alert">{error ?? "설정을 불러오지 못했습니다."}</p><button type="button" onClick={() => void refresh()}>다시 불러오기</button></section>;
  const expectedLeverage = `레버리지 변경 ${symbol} ${draft.requestedLeverage}배`;
  const expectedMargin = `증거금 방식 변경 ${symbol} ${draft.marginType}`;
  const marginModeCompatible = leverageInfo?.multiAssetsMargin === false
    || (leverageInfo?.multiAssetsMargin === true && draft.marginType === "CROSSED");
  const effectivePositionLeverage = leverageInfo?.positionRiskAvailable === false || leverageInfo?.ok === false
    ? "확인 불가"
    : leverageInfo?.effectivePositionLeverage == null ? "해당 없음" : `${leverageInfo.effectivePositionLeverage}x`;
  return <section className="arena-live-settings" aria-labelledby="arena-live-settings-title" data-testid="arena-live-settings">
    <header><div><h2 id="arena-live-settings-title">Arena Live 거래 설정</h2><p>Arena 전용 설정 파일에 저장합니다. Live 권한과 계정은 공유된 안전 게이트를 사용하며 저장만으로 세션·주문·거래소 설정을 변경하지 않습니다.</p></div><span>{saved.authorization.liveAllowed && saved.authorization.riskSettingsConfirmed ? "공용 Live 게이트 확인됨" : "공용 Live 게이트 미충족"}</span><span data-testid="arena-live-settings-dirty" data-pending={dirty}>{dirty ? "저장 대기 중" : "저장값과 일치"}</span></header>
    <form onSubmit={(event) => void save(event)}>
      <section aria-label="Arena Live 진입 설정"><h3>진입 크기 · 레버리지</h3>
        <label>포지션 크기 방식<select value={draft.positionSizeMode} onChange={(event) => update("positionSizeMode", event.target.value as ArenaLivePreferences["positionSizeMode"])}><option value="FIXED_USDT">고정 USDT 명목 금액</option><option value="BALANCE_PERCENT">가용 잔액 비율</option></select></label>
        {draft.positionSizeMode === "FIXED_USDT" ? <label>고정 주문 명목 금액 (USDT)<input type="number" min="1" step="1" value={draft.fixedOrderUsdt} onChange={(event) => update("fixedOrderUsdt", Number(event.target.value))} /></label> : <label>주문 비율 (%)<input type="number" min="0.01" max={draft.maxPositionSizePct} step="0.01" value={draft.positionSizePct} onChange={(event) => update("positionSizePct", Number(event.target.value))} /></label>}
        <label>Arena 최대 주문 명목 (USDT)<input type="number" min="1" step="1" value={draft.maxPositionNotionalUsdt} onChange={(event) => update("maxPositionNotionalUsdt", Number(event.target.value))} /></label>
        <label>Arena 최대 잔액 대비 포지션 (%)<input type="number" min="0.01" max="100" step="0.01" value={draft.maxPositionSizePct} onChange={(event) => update("maxPositionSizePct", Number(event.target.value))} /></label>
        <label>요청 레버리지<input type="number" min="1" max={saved.authorization.configuredGlobalMaxLeverage} step="1" value={draft.requestedLeverage} onChange={(event) => update("requestedLeverage", Number(event.target.value))} /></label>
        <label>요청 증거금 방식<select value={draft.marginType} onChange={(event) => update("marginType", event.target.value as ArenaLivePreferences["marginType"])}><option value="ISOLATED" disabled={leverageInfo?.multiAssetsMargin === true}>격리</option><option value="CROSSED">교차</option></select></label>
        <section aria-label="실제 거래소 규칙 기준 주문 가능 크기" data-testid="arena-order-feasibility">
          <h4>주문 크기 사전 확인 · {symbol}</h4>
          {currentFeasibility && feasibilityResult ? <>
            <p role={feasibilityResult.status === "blocked" ? "alert" : "status"} data-status={feasibilityResult.status}>
              {feasibilityResult.status === "feasible" ? "현재 입력은 사전 주문 크기 검사를 통과했습니다. 실제 주문 승인은 아닙니다." : feasibilityResult.status === "blocked" ? "현재 입력은 주문 크기/거래소 최소 조건과 맞지 않습니다." : "인증 계정 또는 시장 규칙 조회가 부족해 판정할 수 없습니다."}
            </p>
            <p>요청 명목 {feasibilityResult.requestedNotional == null ? "확인 불가" : `${feasibilityResult.requestedNotional.toFixed(2)} USDT`} · step 내림 후 {feasibilityResult.roundedRequestedNotional == null ? "확인 불가" : `${feasibilityResult.roundedRequestedNotional.toFixed(2)} USDT`} · 수량 {feasibilityResult.quantityAtRequestedNotional ?? "확인 불가"}</p>
            <p>가용 잔액 {feasibilityResult.availableBalance == null ? "확인 불가" : `${feasibilityResult.availableBalance.toFixed(2)} ${currentFeasibility.account.unit ?? "단위 미확인"}`} · Arena/전역 한도 {feasibilityResult.effectiveMaximumNotional == null ? "확인 불가" : `${feasibilityResult.effectiveMaximumNotional.toFixed(2)} USDT 명목`} · 요청 레버리지 기준 단순 초기증거금 {feasibilityResult.grossInitialMarginEstimate == null ? "확인 불가" : `${feasibilityResult.grossInitialMarginEstimate.toFixed(2)} ${currentFeasibility.account.unit ?? "단위 미확인"} (비용 제외 추정)`}</p>
            <p>Binance 시장가 최소 수량 {feasibilityResult.minimumQuantity ?? "확인 불가"} · 예상 최소 명목 {feasibilityResult.minimumFeasibleNotional == null ? "확인 불가" : `${feasibilityResult.minimumFeasibleNotional.toFixed(2)} USDT`} · 기준가 {currentFeasibility.market.referencePrice ?? "미확인"} · mark price {currentFeasibility.market.markPrice ?? "미확인"}</p>
            <p>Binance MARKET_LOT_SIZE 최소/최대/step {currentFeasibility.exchangeRules?.minQuantity ?? "?"} / {currentFeasibility.exchangeRules?.maxQuantity ?? "?"} / {currentFeasibility.exchangeRules?.quantityStep ?? "?"} · MIN_NOTIONAL {currentFeasibility.exchangeRules?.minNotional ?? "?"} · PRICE_FILTER 최소/최대/tick {currentFeasibility.exchangeRules?.priceFilter?.minimumPrice ?? "?"} / {currentFeasibility.exchangeRules?.priceFilter?.maximumPrice ?? "?"} / {currentFeasibility.exchangeRules?.priceFilter?.tickSize ?? "?"}</p>
            <p>계좌 {currentFeasibility.account.status === "authenticated-read-only" ? `인증 읽기 전용 · ${currentFeasibility.account.observedAt}` : currentFeasibility.account.message} · 시세 {currentFeasibility.market.source} {currentFeasibility.market.observedAt ?? "미확인"} · 심볼 규칙 {currentFeasibility.exchangeRules?.source ?? "미확인"}</p>
            {feasibilityResult.reasons.map((reason) => <p key={reason} role="alert">{reason}</p>)}
          </> : <p role="status">인증 계좌·Binance 시장가 규칙 조회 중이거나 사용할 수 없습니다. 조회 실패 시 오래된 값을 대신 사용하지 않습니다.</p>}
          <p>이 표시는 주문 크기 검사만 요약하며 실제 주문 승인은 아닙니다. 심볼 레버리지/증거금 read-back과 승인된 활성 Live 세션도 별도 필요합니다. 진입 시 기존 Live 실행 엔진이 최신 잔액, 위험 한도, 거래소 규칙과 계정 상태를 다시 검사합니다.</p>
        </section>
        <p>저장값: {draft.positionSizeMode === "FIXED_USDT" ? `${draft.fixedOrderUsdt} USDT` : `가용 잔액 ${draft.positionSizePct}%`} · {draft.requestedLeverage}x / {draft.marginType}</p>
        <p>현재 서버 실효값: 주문 비율 {saved.effective.positionSizePct}% · 최대 명목 {saved.effective.risk.maxPositionNotionalUsdt} USDT · 잔액 대비 {saved.effective.risk.maxPositionSizePct}% · Binance 심볼 설정 {leverageInfo?.currentExchangeLeverage ?? "확인 불가"}x / {leverageInfo?.currentMarginType ?? "확인 불가"} · 보유 포지션 실효 레버리지 {effectivePositionLeverage}</p>
        <p data-testid="arena-live-exchange-compatibility">계정 자산 모드: {leverageInfo?.multiAssetsMargin === true ? "Multi-Assets (CROSSED만 지원)" : leverageInfo?.multiAssetsMargin === false ? "Single-Asset (종목별 CROSSED/ISOLATED 선택 가능)" : "확인 불가"} · accountConfig 거래 상태 {leverageInfo?.accountTradingCapability === true ? "허용" : leverageInfo?.accountTradingCapability === false ? "차단" : "미확인"} · API Futures 권한 {leverageInfo?.apiOrderPermission === "enabled" ? "확인됨(실주문 미검증)" : leverageInfo?.apiOrderPermission === "disabled" ? "꺼짐" : leverageInfo?.apiOrderPermission === "authentication_failed" ? `인증/IP 실패${leverageInfo.apiOrderPermissionFailure === "authentication" ? " · Futures 권한 미확인" : ""}` : "미확인"} · 포지션 모드 {leverageInfo?.positionMode === "hedge" ? "양방향" : leverageInfo?.positionMode === "one-way" ? "단방향" : "미확인"}</p>
        {!marginModeCompatible ? <p role="alert">{leverageInfo?.multiAssetsMargin === true && draft.marginType === "ISOLATED" ? "요청한 격리 증거금은 현재 Multi-Assets 계정 모드와 호환되지 않습니다. Arena가 계정 모드를 바꾸지 않습니다. 교차를 선택하거나 Binance에서 계정 자산 모드를 별도로 변경하세요." : "계정 자산 모드를 확인할 수 없어 증거금 설정 변경을 차단합니다."}</p> : null}
        <p>저장된 요청값은 다음 Live 세션에 스냅샷되어 적용됩니다. 현재 세션의 승인 설정과 열린 포지션은 변경하지 않습니다. 실효값은 공용 한도와 교집합이며 거래소 확인값과 다르면 신규 주문이 차단됩니다. 저장은 레버리지/증거금 거래소 변경을 수행하지 않습니다.</p>
      </section>
      <section aria-label="Arena Live 보호와 위험 설정"><h3>TP/SL · 위험 한도</h3>
        <label>익절 가격 이동률 (%)<input type="number" min="0.01" step="0.01" value={draft.takeProfitPct} onChange={(event) => update("takeProfitPct", Number(event.target.value))} /></label>
        <label>손절 가격 이동률 (%)<input type="number" min="0.01" step="0.01" value={draft.stopLossPct} onChange={(event) => update("stopLossPct", Number(event.target.value))} /></label>
        <label><input type="checkbox" checked={draft.useAtrBasedTpSl} onChange={(event) => update("useAtrBasedTpSl", event.target.checked)} /> ATR 기반 TP/SL (다음 진입부터)</label>
        {draft.useAtrBasedTpSl ? <><label>ATR 익절 배수<input type="number" min="0.1" step="0.1" value={draft.atrTpMultiplier} onChange={(event) => update("atrTpMultiplier", Number(event.target.value))} /></label><label>ATR 손절 배수<input type="number" min="0.1" step="0.1" value={draft.atrSlMultiplier} onChange={(event) => update("atrSlMultiplier", Number(event.target.value))} /></label></> : null}
        <label>Arena 일 손실 제한 (%)<input type="number" min="0.01" max="99.99" step="0.01" value={Math.abs(draft.maxDailyLossPct)} onChange={(event) => update("maxDailyLossPct", -Math.abs(Number(event.target.value)))} /></label>
        <label>Arena 누적 손실 제한 (%)<input type="number" min="0.01" max="99.99" step="0.01" value={Math.abs(draft.maxTotalLossPct)} onChange={(event) => update("maxTotalLossPct", -Math.abs(Number(event.target.value)))} /></label>
        <label>Arena 연속 손실 제한 횟수<input type="number" min="1" step="1" value={draft.maxConsecutiveLosses} onChange={(event) => update("maxConsecutiveLosses", Number(event.target.value))} /></label>
        <label>Arena 일일 거래 횟수 제한<input type="number" min="1" step="1" value={draft.maxTradesPerDay} onChange={(event) => update("maxTradesPerDay", Number(event.target.value))} /></label>
        <p>BE·추적 손절·최대 보유 시간은 Live 실행 경로에서 검증된 지원이 없어 비활성입니다. Paper에서는 기존 기능을 유지합니다. 손실·포지션 한도는 전역 안전 한도보다 완화되지 않습니다.</p>
      </section>
      <div className="arena-live-settings-actions"><button type="submit" disabled={busy || !dirty}>{busy ? "저장 중…" : "Arena Live 설정 저장"}</button><button type="button" disabled={busy} onClick={() => { setDraft(saved.preferences); setError(null); setStatus(null); }}>저장값 불러오기</button><Link href="/settings">공용 Live 권한·전역 안전 설정</Link></div>
      <p role={error ? "alert" : "status"}>{error ?? status ?? `설정 revision ${saved.revision} · 다음 Live 세션부터 적용 · Live 권한 ${saved.authorization.liveAllowed ? "허용" : "차단"} · 공용 위험 확인 ${saved.authorization.riskSettingsConfirmed ? "확인됨" : "미확인"}`}</p>
    </form>
    <section aria-label="Binance 확인 레버리지 상태" className="arena-live-leverage"><h3>거래소 확인 설정 · 별도 명시 동작</h3>
      <label>심볼<input value={symbol} onChange={(event) => setSymbol(event.target.value.toUpperCase())} /></label>
      <dl className="arena-live-leverage-summary" data-testid="arena-live-leverage-summary">
        <div><dt>Arena 요청 레버리지</dt><dd>{draft.requestedLeverage}x</dd></div>
        <div><dt>거래소 적용 레버리지</dt><dd>{leverageInfo?.currentExchangeLeverage ?? "확인 불가"}x</dd></div>
        <div><dt>Rextora 위험 상한</dt><dd>{saved.authorization.configuredGlobalMaxLeverage}x</dd></div>
        <div><dt>거래소 종목 한도</dt><dd>{leverageInfo?.bracketOneMaximum ?? "확인 불가"}x</dd></div>
        <div><dt>증거금 방식</dt><dd>{draft.marginType} 요청 · {leverageInfo?.currentMarginType ?? "거래소 미확인"}</dd></div>
        <div><dt>신규 진입 가능 여부</dt><dd data-testid="arena-settings-entry-readiness">{entryReadiness?.newExposurePermitted ? "서버 점검 통과" : "차단 또는 확인 중"}</dd></div>
      </dl>
      {entryReadiness && !entryReadiness.newExposurePermitted ? <p role="alert" data-testid="arena-settings-entry-blockers">{(entryReadiness.configurationReadiness?.newExposureBlockReasons ?? entryReadiness.newExposureBlockReasons ?? []).slice(0, 3).join(" · ") || "서버 신규 진입 사유를 확인할 수 없어 신규 주문은 차단 상태로 표시합니다."}</p> : null}
      <p>{leverageInfo?.message ?? "읽기 전용 상태 조회 중"}</p>
      <label>별도 거래소 변경 확인<input value={exchangeConfirmation} onChange={(event) => setExchangeConfirmation(event.target.value)} placeholder={expectedLeverage} autoComplete="off" /></label>
      <button type="button" disabled={exchangeBusy || !leverageInfo?.ok || exchangeConfirmation !== expectedLeverage} onClick={() => void applyExchangeConfiguration("leverage")}>{exchangeBusy ? "처리 중…" : `${symbol} 레버리지 별도 적용`}</button>
      <button type="button" disabled={exchangeBusy || !leverageInfo?.ok || !marginModeCompatible || leverageInfo.currentMarginType === draft.marginType || exchangeConfirmation !== expectedMargin} onClick={() => void applyExchangeConfiguration("margin")}>{symbol} 증거금 방식 별도 적용</button>
      <Link href="/settings">Rextora 전역 최대 레버리지 설정 · 거래 모드</Link>
      <p>별도 적용은 이미 승인된 Live 세션, 계정 대조, 계정 내 포지션·일반 주문·보호 주문 부재, Binance symbol bracket을 서버가 확인합니다. 적용 후 거래소 설정과 계좌 진입 준비 상태를 다시 읽습니다. 본 작업은 거래소 변경 요청을 실행하지 않았습니다.</p>
    </section>
  </section>;
}
