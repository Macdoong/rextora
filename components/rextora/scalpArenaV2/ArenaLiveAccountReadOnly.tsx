"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

type LivePosition = { symbol: string; positionSide: "LONG" | "SHORT"; quantity: number; entryPrice: number; markPrice: number; unrealizedPnl: number; leverage: number | null; marginType: string | null; liquidationPrice: number | null; protection: "verified" | "missing"; arenaTracked: boolean };
type LiveAccount = {
  status: "connected" | "unavailable";
  readOnly: boolean;
  observedAt?: string;
  liveModeSelectable: boolean;
  accountConnected: boolean;
  liveSessionAuthorized: boolean;
  liveExecutionReady: boolean;
  liveExecutionEnabled: boolean;
  newExposurePermitted: boolean;
  positionClosurePermitted: boolean;
  sessionStartPermitted: boolean;
  sessionEndPermitted: boolean;
  executionPendingOrUncertain: boolean;
  sessionRecoveryRequired: boolean;
  sessionRecoveryStatus: "ready" | "recovery_required" | "uncertain" | "verified" | null;
  sessionRecoveryMessage: string | null;
  liveEnvironment: "mainnet" | "testnet";
  protectionReady: boolean;
  closePermission: boolean;
  capabilityBlockReasons: string[];
  newExposureBlockReasons?: string[];
  session: null | { id: string; status: "active" | "ended" | "recovery_required"; startedAt: string; authorizedBy: string; authorizationScope: "new_exposure_and_close" | "close_only"; recoveryStatus: "ready" | "recovery_required" | "uncertain" | "verified"; recoveryMessage: string | null; lastReconciledAt: string | null; executionState: "idle" | "pending_or_uncertain"; lastExecutionMessage: string | null; accounting?: null | { fills: Array<{ symbol: string; positionSide: string; orderId: number; tradeId: number; executedAt: number; quantity: number; price: number; realizedPnlUsdt: number; commissionAmount: number; commissionAsset: string; maker: boolean; commissionUsdt: number | null; conversion: null | { source: string; price: number; tradeAt: number } }>; funding: Array<{ symbol: string; transactionId: number; tradeId: string | null; time: number; amount: number; asset: string; status: "attributed" | "unresolved"; reason: string | null }>; history: { tradesComplete: boolean; fundingComplete: boolean; withinExchangeRetention: boolean }; grossRealizedPnlUsdt: number | null; commissionUsdt: number | null; fundingUsdt: number | null; netPnlUsdt: number | null; unresolvedCount: number; unresolvedReasons: string[]; reconciledAt: string } };
  source: string;
  message: string;
  riskSettings?: { confirmed: boolean; liveAllowed: boolean; orderSizeMode: string; orderSize: number; maxPositionNotionalUsdt: number; maxPositionSizePct: number; maxDailyLossPct: number; maxTotalLossPct: number; maxLeverage: number; takeProfitPct: number; stopLossPct: number; protectionRequired: boolean };
  account?: { equity: number; walletBalance: number; availableBalance: number; usdtWalletBalance: number | null; usdtAvailableBalance: number | null; unrealizedPnl: number; unit: "USD" | "USDT"; canTrade: boolean; futuresAccountV2CanTrade: boolean | null; accountConfigurationCanTrade: boolean; accountCapabilityContradictory: boolean; positionMode: "hedge" | "one-way"; multiAssetsMargin: boolean; openPositionCount: number; openOrderCount: number; openAlgoOrderCount: number; bnbFeeBurn: boolean | null; positions: LivePosition[] };
  apiOrderPermission?: "enabled" | "disabled" | "authentication_failed" | "unverified";
  apiOrderPermissionFailure?: "authentication" | "unavailable";
  configurationReadiness?: { accountTradingCapability: { futuresAccountV2CanTrade: boolean | null; accountConfigurationCanTrade: boolean; contradictory: boolean; combinedCanTrade: boolean } | null; apiOrderPermission: "enabled" | "disabled" | "authentication_failed" | "unverified"; multiAssetsMargin: boolean | null; positionMode: "hedge" | "one-way" | null; requestedLeverage: number | null; requestedMarginType: "ISOLATED" | "CROSSED" | null; marginModeCompatible: boolean | null; marginModeReason: string; symbol?: string; exchangeLeverage?: number | null; globalLeverageMaximum?: number | null; exchangeSymbolMaximum?: number | null; exchangeMarginType?: "ISOLATED" | "CROSSED" | null; leverageMatches?: boolean | null; marginMatches?: boolean | null; symbolConfigurationAvailable?: boolean; newExposurePermitted?: boolean; newExposureBlockReasons?: string[]; observedAt?: string | null; actualOrderExecutionVerified: false };
  sources?: Record<string, "available" | "unavailable">;
};
type LiveExecutionReceipt = {
  action: "long" | "short" | "close";
  symbol?: string;
  direction?: string;
  positionSide?: string;
  status: string;
  quantity?: number;
  executedQuantity?: number;
  averagePrice?: number;
  remainingQuantity?: number;
  protection?: string;
};
function money(value: number | undefined | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 }).format(value)
    : "확인할 수 없음";
}

function accountingAmount(value: number | undefined | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 8 }).format(value)
    : "미확정";
}

function quantity(value: number | undefined | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 8 }).format(value)
    : "확인할 수 없음";
}

function price(value: number | undefined | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 8 }).format(value)
    : "확인할 수 없음";
}

function actionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `arena-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function commissionAssets(fills: NonNullable<NonNullable<LiveAccount["session"]>["accounting"]>["fills"]): string {
  const amounts = new Map<string, number>();
  for (const fill of fills) amounts.set(fill.commissionAsset, (amounts.get(fill.commissionAsset) ?? 0) + fill.commissionAmount);
  return amounts.size ? [...amounts].map(([asset, amount]) => `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 8 }).format(amount)} ${asset}`).join(" · ") : "기록 없음";
}

export function ArenaLiveAccountReadOnly({ onClose }: { onClose: () => void }) {
  const [result, setResult] = useState<LiveAccount | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmedCue, setConfirmedCue] = useState<"long" | "short" | "close" | null>(null);
  const [executionReceipt, setExecutionReceipt] = useState<LiveExecutionReceipt | null>(null);
  const [symbol, setSymbol] = useState("BTCUSDT");
  const [confirmLive, setConfirmLive] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [clock, setClock] = useState(0);
  const autoRefreshAttemptedFor = useRef<string | null>(null);
  const snapshotAt = result?.observedAt ? Date.parse(result.observedAt) : Number.NaN;
  const snapshotAge = clock - snapshotAt;
  const accountFresh = result?.status === "connected" && !loading && !error
    && Number.isFinite(snapshotAt) && snapshotAge >= -5_000 && snapshotAge <= 30_000;

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/rextora/scalp-arena/live-account?readOnly=true&symbol=${encodeURIComponent(symbol.trim().toUpperCase())}`, { cache: "no-store" });
      const payload = await response.json() as { data?: LiveAccount; error?: string };
      if (!response.ok || !payload.data) throw new Error(payload.error ?? "실계좌 조회 응답을 확인할 수 없습니다.");
      setResult(payload.data);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "실계좌 조회에 실패했습니다.");
    } finally { setLoading(false); }
  }, [symbol]);

  useEffect(() => {
    const load = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(load);
  }, [refresh]);
  useEffect(() => {
    if (result?.status !== "connected" || loading || error) return;
    const observedAt = result.observedAt ?? "missing-observation-time";
    const observedAtMs = Date.parse(result.observedAt ?? "");
    const ageMs = Number.isFinite(observedAtMs) ? Date.now() - observedAtMs : 30_001;
    const delayMs = Math.max(0, 30_000 - ageMs + 50);
    const timer = window.setTimeout(() => {
      // A stale response must remain fail-closed, but should not leave the
      // approval UI stuck when a single safe read-only refresh can recover it.
      // Limit each snapshot to one automatic retry; failed/stale retries leave
      // the manual refresh available and never affect session or order state.
      if (autoRefreshAttemptedFor.current === observedAt) return;
      autoRefreshAttemptedFor.current = observedAt;
      void refresh();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [result?.status, result?.observedAt, loading, error, refresh]);
  useEffect(() => {
    const updateClock = () => setClock(Date.now());
    updateClock();
    const timer = window.setInterval(updateClock, 5_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape" && !working) onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, working]);

  const perform = async (action: "start" | "reauthorize" | "end" | "long" | "short" | "close" | "reconcile_accounting" | "reconcile", position?: LivePosition) => {
    if (working) return;
    setWorking(true);
    setNotice(null);
    setError(null);
    setExecutionReceipt(null);
    setConfirmedCue(null);
    try {
      const response = await fetch("/api/rextora/scalp-arena/live-session", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action,
          actionId: actionId(),
          ...(action === "reconcile_accounting" && result?.session ? { sessionId: result.session.id } : {}),
          ...(action === "start" || action === "reauthorize" ? { confirmLive, confirmationText: confirmText } : {}),
          ...(action === "long" || action === "short" ? { symbol: symbol.trim().toUpperCase() } : {}),
          ...(action === "close" ? { symbol: position?.symbol, positionSide: position?.positionSide } : {}),
        }),
      });
      const payload = await response.json() as { ok?: boolean; data?: { result?: { message?: string; ok?: boolean; execution?: Omit<LiveExecutionReceipt, "action"> }; session?: unknown }; error?: string };
      if (!response.ok) throw new Error(payload.error ?? payload.data?.result?.message ?? "Live 요청이 거부되었습니다.");
      const execution = payload.data?.result?.execution;
      if (execution?.status) setExecutionReceipt({ ...execution, action: action === "long" || action === "short" || action === "close" ? action : "close" });
      const message = payload.data?.result?.message ?? (action === "start" ? "Live 세션이 승인되어 시작되었습니다." : action === "end" ? "Live 세션이 종료되었습니다." : action === "reconcile" ? "읽기 전용 Binance 상태 대조를 완료했습니다. 새 진입은 별도 재승인 전까지 차단됩니다." : "요청이 처리되었습니다.");
      if (execution && execution.status !== "UNCERTAIN" && execution.protection !== "unverified") {
        setConfirmedCue(action === "long" ? "long" : action === "short" ? "short" : action === "close" ? "close" : null);
      }
      if (payload.ok === false || payload.data?.result?.ok === false) setError(message);
      else setNotice(message);
      if (action === "start" || action === "reauthorize" || action === "end") { setConfirmLive(false); setConfirmText(""); }
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Live 요청을 완료하지 못했습니다.");
      await refresh();
    } finally { setWorking(false); }
  };

  return <div className="v2-live-account-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !working) onClose(); }}>
    <section className="v2-live-account-panel" role="dialog" aria-modal="true" aria-labelledby="v2-live-account-title" data-testid="arena-live-account-panel" data-live-session={result?.liveSessionAuthorized ? "authorized" : "inactive"}>
      <header><div><p className="arena-v2-eyebrow">BINANCE LIVE WORKSPACE · MANUAL</p><h2 id="v2-live-account-title">실전매매 계좌·세션</h2></div><button type="button" className="v2-button" aria-label="실전매매 닫기" disabled={working} onClick={onClose}>닫기</button></header>
      <p className="v2-live-account-safety">실계좌 잔액과 포지션을 읽고, 승인된 Live 세션에서 수동 주문을 보냅니다. 체결·보호 상태는 Binance 응답으로 확인된 뒤에만 표시됩니다. Paper 잔액과 주문 경로는 분리되어 있습니다.</p>
      {loading ? <p role="status">인증된 Binance 계좌 응답 확인 중…</p> : error && !result ? <section className="v2-live-account-unavailable" role="alert"><p>계좌 확인 불가 · {error}</p><Link href="/settings" onClick={onClose}>거래·위험 설정 확인 ↗</Link></section> : result?.status !== "connected" ? <section className="v2-live-account-unavailable" role="status">
        <strong>Binance 계좌 연결 상태: 확인 불가</strong><p>{result?.message ?? "인증된 실계좌 값을 확인할 수 없습니다."}</p>
        {result?.sources ? <p>확인 상태: {Object.entries(result.sources).map(([key, state]) => `${key} ${state === "available" ? "확인됨" : "확인 불가"}`).join(" · ")}</p> : null}
        <p>모의 잔액이나 오래된 계좌 값은 대신 표시하지 않습니다.</p>
        {result?.capabilityBlockReasons.length ? <ul aria-label="Live 시작 조건">{result.capabilityBlockReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
        <Link href="/settings" onClick={onClose}>거래·위험 설정 확인 ↗</Link>
      </section> : <>
        <p className="v2-live-account-status" role="status" data-testid="arena-live-account-freshness" data-fresh={accountFresh}>{result.liveEnvironment === "mainnet" ? "Binance Mainnet" : "Binance Testnet"} · {accountFresh ? "인증 계좌 연결 · 최신" : "계좌 스냅샷 오래됨 · 새 진입 차단"} · {result.liveSessionAuthorized ? `Live 세션 승인·활성 · 신규 진입 ${result.newExposurePermitted ? "허용 조건 통과" : "차단"} · ${result.session?.authorizedBy ?? "승인 사용자"}` : "Live 세션 비활성"} · 조회 {result.observedAt ? new Date(result.observedAt).toLocaleString("ko-KR") : "시각 확인 불가"}</p>
        {!accountFresh ? <p className="v2-live-account-unavailable" role="alert">계좌 스냅샷이 30초를 넘었거나 시각이 없어 현재 연결로 간주하지 않습니다. 새 진입은 차단되며, 청산 요청은 서버가 거래소 상태를 다시 확인합니다.</p> : null}
        <dl className="v2-live-account-metrics">
          <div><dt>계좌 평가액</dt><dd>{money(result.account?.equity)} {result.account?.unit}</dd></div>
          <div><dt>주문 가능 잔액</dt><dd>{money(result.account?.availableBalance)} {result.account?.unit}</dd></div>
          <div><dt>지갑 잔액</dt><dd>{money(result.account?.walletBalance)} {result.account?.unit}</dd></div>
          <div><dt>미실현 손익</dt><dd>{money(result.account?.unrealizedPnl)} {result.account?.unit}</dd></div>
          <div><dt>USDT 지갑</dt><dd>{money(result.account?.usdtWalletBalance)} USDT</dd></div>
          <div><dt>USDT 주문 가능</dt><dd>{money(result.account?.usdtAvailableBalance)} USDT</dd></div>
          <div><dt>포지션 모드</dt><dd>{result.account?.positionMode === "hedge" ? "양방향" : result.account?.positionMode === "one-way" ? "단방향" : "확인 불가"}</dd></div>
          <div><dt>계정 자산 모드</dt><dd>{result.account?.multiAssetsMargin === true ? "Multi-Assets · 교차 전용" : result.account?.multiAssetsMargin === false ? "Single-Asset" : "확인 불가"}</dd></div>
          <div><dt>미체결 주문</dt><dd>일반 {result.account?.openOrderCount != null && result.account.openAlgoOrderCount != null ? result.account.openOrderCount - result.account.openAlgoOrderCount : "확인 불가"} · Algo {result.account?.openAlgoOrderCount ?? "확인 불가"}</dd></div>
        </dl>
        <p className="v2-live-account-status" data-testid="arena-bnb-fee-burn">BNB 수수료 할인 상태 · {result.account?.bnbFeeBurn === true ? "Binance API 확인: 사용" : result.account?.bnbFeeBurn === false ? "Binance API 확인: 미사용" : "인증 API에서 확인되지 않음"}</p>
        <section className="v2-live-account-risk" aria-label="Binance Live 준비 상태" data-testid="arena-live-readiness-details">
          <strong>거래 준비 점검 · 실제 주문 미실행</strong>
          <dl className="v2-live-account-metrics">
            <div><dt>Futures account V2 canTrade</dt><dd>{result.account?.futuresAccountV2CanTrade === true ? "허용" : result.account?.futuresAccountV2CanTrade === false ? "차단" : "미확인 · 보조 응답"}</dd></div>
            <div><dt>accountConfig canTrade</dt><dd>{result.account?.accountConfigurationCanTrade === true ? "허용" : result.account?.accountConfigurationCanTrade === false ? "차단" : "미확인"}</dd></div>
            <div><dt>API Futures 권한</dt><dd>{result.apiOrderPermission === "enabled" ? "API Restrictions 확인: 사용 · 실제 주문은 미검증" : result.apiOrderPermission === "disabled" ? "API Restrictions 확인: 꺼짐" : result.apiOrderPermission === "authentication_failed" ? `API Restrictions 인증/IP 실패${result.apiOrderPermissionFailure === "authentication" ? " · Futures 권한 미확인" : ""}` : "ORDER_PERMISSION_UNVERIFIED"}</dd></div>
            <div><dt>요청 증거금 호환</dt><dd>{result.configurationReadiness?.requestedMarginType ?? "요청 설정 확인 불가"} · {result.configurationReadiness?.marginModeCompatible === true ? "호환" : result.configurationReadiness?.marginModeCompatible === false ? result.configurationReadiness.marginModeReason : "계정 모드 확인 불가"}</dd></div>
            <div><dt>신규 노출 승인</dt><dd>{result.newExposurePermitted ? "가능 조건 통과" : "차단"}</dd></div>
            <div><dt>TP/SL 매니저</dt><dd>{result.protectionReady ? "준비됨 · 세션 비활성" : "준비되지 않음"}</dd></div>
            <div><dt>{symbol || "심볼"} 레버리지</dt><dd>Arena 요청 {result.configurationReadiness?.requestedLeverage ?? "확인 불가"}x · 거래소 {result.configurationReadiness?.exchangeLeverage ?? "확인 불가"}x · 전역 상한 {result.configurationReadiness?.globalLeverageMaximum ?? "확인 불가"}x · 종목 한도 {result.configurationReadiness?.exchangeSymbolMaximum ?? "확인 불가"}x</dd></div>
            <div><dt>{symbol || "심볼"} 증거금</dt><dd>Arena 요청 {result.configurationReadiness?.requestedMarginType ?? "확인 불가"} · 거래소 {result.configurationReadiness?.exchangeMarginType ?? "확인 불가"}</dd></div>
          </dl>
          <p>Multi-Assets 모드는 USDⓈ-M 교차 증거금만 지원합니다. 격리 증거금을 쓰려면 Binance에서 Single-Asset 모드로 전환해야 합니다. 반대로 Single-Asset 모드는 종목별 교차 또는 격리를 선택할 수 있습니다. Rextora는 이 계정 모드를 자동 변경하지 않습니다.</p>
          <p>읽기 전용 권한 조회는 API 키의 Futures 허용 플래그를 보여 줄 뿐, 실제 주문 성공이나 체결을 검증하지 않습니다.</p>
          {!result.configurationReadiness?.newExposurePermitted && result.configurationReadiness?.newExposureBlockReasons?.some((reason) => reason.includes("불일치") || reason.includes("초과") || reason.includes("거래소 확인 레버리지") || reason.includes("증거금 방식을 읽지"))
            ? <p role="alert" data-testid="arena-live-symbol-mismatch">{result.configurationReadiness.newExposureBlockReasons.filter((reason) => reason.includes("불일치") || reason.includes("초과") || reason.includes("거래소 확인 레버리지") || reason.includes("증거금 방식을 읽지")).join(" · ")}</p> : null}
        </section>
        <section className="v2-live-account-risk" aria-label="현재 매매와 위험 설정">
          <div><strong>현재 적용 설정</strong><Link href="/settings" onClick={onClose}>거래·위험 설정 열기 ↗</Link></div>
          <p>주문 규모 {result.riskSettings?.orderSizeMode === "BALANCE_PERCENT" ? `${money(result.riskSettings.orderSize)}% 잔액` : `${money(result.riskSettings?.orderSize)} USDT`} · 최대 포지션 {money(result.riskSettings?.maxPositionNotionalUsdt)} USDT · 위험 확인 {result.riskSettings?.confirmed ? "완료" : "필요"}</p>
          <p>일 손실 {money(result.riskSettings?.maxDailyLossPct)}% · 전체 손실 {money(result.riskSettings?.maxTotalLossPct)}% · 최대 레버리지 {money(result.riskSettings?.maxLeverage)}x · TP/SL {money(result.riskSettings?.takeProfitPct)}% / {money(result.riskSettings?.stopLossPct)}%</p>
        </section>
        {!result.newExposurePermitted && result.newExposureBlockReasons?.length ? <section className="v2-live-account-unavailable" aria-label="신규 진입 차단 사유" data-testid="arena-live-entry-blockers">
          <strong>신규 진입 차단 · 서버 확인 사유</strong><ul>{result.newExposureBlockReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        </section> : result.newExposurePermitted ? <p className="v2-live-account-status" data-testid="arena-live-entry-permitted">신규 노출 조건 통과 · 계좌·세션·거래소 설정의 서버 확인 결과입니다. 실제 주문은 제출 시 다시 검증됩니다.</p> : <p className="v2-live-account-unavailable">신규 진입 가능 여부를 확인할 수 없습니다. 안전을 위해 새 진입은 차단됩니다.</p>}
        {result.executionPendingOrUncertain ? <p className="v2-live-account-unavailable" role="alert">주문 상태 미확정 · 신규 진입은 차단되어 있습니다. 계좌와 주문 내역을 확인하고, 열린 포지션은 안전 종료만 가능합니다. {result.session?.lastExecutionMessage}</p> : null}
        {result.sessionRecoveryRequired ? <section className="v2-live-account-unavailable" role="alert" aria-label="Live 세션 복구 상태" data-testid="arena-live-recovery-state">
          <strong>{result.sessionRecoveryStatus === "verified" ? "세션 복구 대조 완료 · 새 진입 승인 필요" : "세션 복구 대조 필요 · 신규 진입 차단"}</strong>
          <p>{result.sessionRecoveryMessage ?? "서버 재시작 이후 저장된 세션과 현재 Binance 상태를 확인해야 합니다."}</p>
          {result.session?.lastReconciledAt ? <small>마지막 대조 {new Date(result.session.lastReconciledAt).toLocaleString("ko-KR")}</small> : null}
          <button type="button" className="v2-button" data-testid="arena-live-reconcile" disabled={working || loading || !accountFresh || result.sources?.positions !== "available" || result.sources?.openOrders !== "available" || result.sources?.protectiveOrders !== "available"} onClick={() => void perform("reconcile")}>계좌·포지션·일반 주문·Algo 보호 주문 다시 대조</button>
          {!accountFresh || result.sources?.positions !== "available" || result.sources?.openOrders !== "available" || result.sources?.protectiveOrders !== "available"
            ? <small>최신 계좌와 포지션·일반 주문·Algo 보호 주문 응답이 모두 확인되어야 대조할 수 있습니다. 확인 불가 값을 0건으로 간주하지 않습니다.</small> : null}
        </section> : null}
        <section className="v2-live-account-positions" aria-label="실제 보유 포지션">
          <h3>Binance 실제 포지션 {result.account?.openPositionCount ?? 0}개 · 미체결 일반·보호 주문 {result.account?.openOrderCount ?? 0}개</h3>
          {result.account?.positions.length ? <ul>{result.account.positions.map((position) => <li key={`${position.symbol}:${position.positionSide}`}>
            <strong>{position.symbol} · {position.positionSide}</strong>
            <span>수량 {quantity(position.quantity)} · 진입 {price(position.entryPrice)} · 표시 가격 {price(position.markPrice)}</span>
            <span>미실현 손익 {money(position.unrealizedPnl)} · 레버리지 {position.leverage == null ? "확인 불가" : `${position.leverage}x`} · 증거금 {position.marginType ?? "미확인"}</span>
            <span>청산가 {position.liquidationPrice == null ? "거래소 응답 없음" : price(position.liquidationPrice)} · TP/SL 보호 {position.protection === "verified" ? "거래소 주문 확인" : "확인되지 않음"}</span>
            {position.arenaTracked
              ? <button type="button" className="v2-live-action v2-live-close" disabled={working || !result.positionClosurePermitted} onClick={() => void perform("close", position)}>즉시 종료 · {position.positionSide}</button>
              : <span className="v2-live-account-unavailable">Arena 세션 추적 대상이 아니므로 이 화면에서 종료할 수 없습니다.</span>}
          </li>)}</ul> : <p>현재 보유 포지션 없음 · 거래소 응답 기준</p>}
        </section>
        <details className="v2-live-account-risk" data-testid="arena-live-accounting-scope">
          <summary>실전 세션 회계 상세 · 체결 수수료·펀딩·순손익</summary>
          <p>계좌 전체 평가액·미실현 손익은 Arena 세션 손익에 합산하지 않습니다. 거래소 확정 체결과 세션 주문 ID만 사용하며, 비용 귀속이 불명확하면 최종 순손익을 확정하지 않습니다.</p>
          {result.session ? <button type="button" className="v2-button" disabled={working || loading} onClick={() => void perform("reconcile_accounting")}>Binance 읽기 전용 기록 대사</button> : <p>활성 Live 세션이 없어 세션 회계를 대사할 수 없습니다.</p>}
          {result.session?.accounting ? <>
            <dl className="v2-live-account-metrics">
              <div><dt>실현 손익</dt><dd>{accountingAmount(result.session.accounting.grossRealizedPnlUsdt)} USDT</dd></div>
              <div><dt>수수료 결제 자산</dt><dd>{commissionAssets(result.session.accounting.fills)}</dd></div>
              <div><dt>USDT 환산 수수료</dt><dd>{accountingAmount(result.session.accounting.commissionUsdt)} USDT</dd></div>
              <div><dt>펀딩비</dt><dd>{accountingAmount(result.session.accounting.fundingUsdt)} USDT</dd></div>
              <div><dt>최종 순손익</dt><dd>{accountingAmount(result.session.accounting.netPnlUsdt)} USDT</dd></div>
              <div><dt>정산 상태</dt><dd>{result.session.accounting.netPnlUsdt == null ? `미확정 · 미해결 ${result.session.accounting.unresolvedCount}건` : "조회된 이력 대사 완료"}</dd></div>
            </dl>
            <ul aria-label="실전 세션 체결 수수료 상세">{result.session.accounting.fills.map((fill) => <li key={`${fill.symbol}:${fill.tradeId}`}>
              {fill.symbol} · {fill.positionSide} · 체결 {fill.tradeId} · {fill.realizedPnlUsdt >= 0 ? "+" : ""}{accountingAmount(fill.realizedPnlUsdt)} 실현 손익 · 수수료 {price(fill.commissionAmount)} {fill.commissionAsset}
              {fill.commissionUsdt == null ? " · USDT 환산 미해결" : ` · ${accountingAmount(fill.commissionUsdt)} USDT 환산`}
              {fill.conversion?.source === "binance-spot-aggTrades" ? ` · 과거 Spot ${price(fill.conversion.price)} @ ${new Date(fill.conversion.tradeAt).toLocaleString("ko-KR")}` : ""}
            </li>)}</ul>
            <ul aria-label="실전 펀딩 대사 상세">{result.session.accounting.funding.map((funding) => <li key={funding.transactionId}>
              {funding.symbol || "심볼 미상"} · {funding.status === "attributed" ? "Arena 귀속" : "귀속 미해결"} · {accountingAmount(funding.amount)} {funding.asset}{funding.reason ? ` · ${funding.reason}` : ""}
            </li>)}</ul>
            {result.session.accounting.unresolvedReasons.length ? <ul role="alert" aria-label="미해결 회계 이유">{result.session.accounting.unresolvedReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
            <small>마지막 대사 {new Date(result.session.accounting.reconciledAt).toLocaleString("ko-KR")} · 이 화면은 거래 수수료를 이중 할인하거나, 현재 BNB 가격으로 과거 비용을 환산하지 않습니다.</small>
          </> : <p>세션별 체결 수수료·펀딩 이력이 아직 대사되지 않았습니다.</p>}
        </details>
        <section className="v2-live-controls" aria-label="실전 수동 매매 제어">
          <div><strong>실전 수동매매</strong><span>기존 조건 기반 관찰 점수는 참고값이며, 자유 수동 진입을 전략 검증으로 표시하지 않습니다.</span></div>
          <label>심볼<input value={symbol} onChange={(event) => setSymbol(event.target.value.toUpperCase())} inputMode="text" autoCapitalize="characters" aria-label="실전 거래 심볼" /></label>
          <div className="v2-live-control-actions">
            <button type="button" className="v2-live-action v2-live-long" disabled={working || loading || !accountFresh || !result.newExposurePermitted || result.executionPendingOrUncertain} onClick={() => void perform("long")}>LONG 진입</button>
            <button type="button" className="v2-live-action v2-live-short" disabled={working || loading || !accountFresh || !result.newExposurePermitted || result.executionPendingOrUncertain} onClick={() => void perform("short")}>SHORT 진입</button>
          </div>
          {!result.newExposurePermitted && result.newExposureBlockReasons?.length ? <ul className="v2-live-exposure-blockers" aria-label="신규 진입 차단 사유" data-testid="arena-live-entry-blockers">{result.newExposureBlockReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
        </section>
        {!result.liveSessionAuthorized ? <section className="v2-live-session-start" aria-label="실전 세션 승인">
          <label className="v2-live-confirm"><input type="checkbox" checked={confirmLive} onChange={(event) => setConfirmLive(event.target.checked)} />실제 자금이 사용될 수 있음을 확인했고, {result.liveEnvironment === "mainnet" ? "Binance Mainnet" : "Binance Testnet"} {result.sessionRecoveryRequired ? "Live 신규 진입 재승인" : "Live 세션 시작"}을 승인합니다.</label>
          <label>확인 문구<input value={confirmText} onChange={(event) => setConfirmText(event.target.value)} placeholder="실전 거래 시작" aria-label="실전 거래 확인 문구" /></label>
          <button type="button" className="v2-live-action v2-live-start" disabled={working || loading || !accountFresh || !result.sessionStartPermitted || !confirmLive || confirmText !== "실전 거래 시작"} onClick={() => void perform(result.sessionRecoveryRequired ? "reauthorize" : "start")}>{working ? "확인 중…" : result.sessionRecoveryRequired ? "복구 대조 후 명시적으로 Live 재승인" : "명시적으로 승인하고 Live 세션 시작"}</button>
          {!result.sessionStartPermitted && result.capabilityBlockReasons.length ? <small>시작할 수 없는 이유: {result.capabilityBlockReasons.join(" · ")}</small> : null}
        </section> : <section className="v2-live-session-start" aria-label="Live 세션 종료">
          <p>세션 승인자 {result.session?.authorizedBy} · 시작 {result.session?.startedAt ? new Date(result.session.startedAt).toLocaleString("ko-KR") : "—"}</p>
          <button type="button" className="v2-live-action v2-live-end" disabled={working || loading || !result.sessionEndPermitted} onClick={() => void perform("end")}>포지션·미체결 주문 확인 후 세션 종료</button>
          {!result.sessionEndPermitted ? <small>실제 포지션과 미체결 주문이 모두 정리된 뒤 종료할 수 있습니다.</small> : null}
        </section>}
      </>}
      {notice ? <p className={`v2-live-account-status${confirmedCue ? ` is-confirmed ${confirmedCue}` : ""}`} data-live-confirmed={confirmedCue ?? ""} role="status">{notice}</p> : null}
      {executionReceipt ? <section className={`v2-live-account-status v2-live-execution-receipt${confirmedCue ? ` is-confirmed ${confirmedCue}` : ""}`} data-live-confirmed={confirmedCue ?? ""} data-testid="arena-live-execution-receipt" aria-live="polite">
        <strong>{executionReceipt.status === "UNCERTAIN" ? "주문 상태 미확정" : executionReceipt.status === "PARTIALLY_FILLED" ? "부분 체결 확인" : "거래소 체결 확인"}</strong>
        <span>{executionReceipt.symbol ?? "—"}{executionReceipt.direction ? ` · ${executionReceipt.direction}` : executionReceipt.positionSide ? ` · ${executionReceipt.positionSide}` : ""} · 상태 {executionReceipt.status}</span>
        {(executionReceipt.quantity ?? executionReceipt.executedQuantity) != null ? <span>체결 수량 {quantity(executionReceipt.quantity ?? executionReceipt.executedQuantity)}</span> : null}
        {executionReceipt.averagePrice != null ? <span>평균 체결가 {price(executionReceipt.averagePrice)}</span> : null}
        {executionReceipt.remainingQuantity != null ? <span>잔여 수량 {quantity(executionReceipt.remainingQuantity)}</span> : null}
        {executionReceipt.protection ? <span>보호 상태 {executionReceipt.protection === "verified" ? "거래소 확인" : "확인되지 않음"}</span> : null}
      </section> : null}
      {error && result ? <p className="v2-live-account-unavailable" role="alert">{error}</p> : null}
      <footer><span>{result?.message ?? "계좌 연결과 주문 권한은 별도로 확인됩니다."}</span><button type="button" className="v2-button" disabled={working || loading} onClick={() => void refresh()}>계좌 새로고침</button></footer>
    </section>
  </div>;
}
