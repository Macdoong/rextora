"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArenaAnalyticsView } from "@/components/rextora/scalpArena/ArenaAnalyticsView";
import { ArenaJournalView, ArenaJournalFilters, INITIAL_JOURNAL_FILTER } from "@/components/rextora/scalpArena/ArenaJournalView";
import { ArenaSessionResult } from "@/components/rextora/scalpArena/ArenaSessionResult";
import { ArenaArtwork } from "@/components/rextora/scalpArena/ArenaArtwork";
import type { ArenaGrade } from "@/src/lib/rextora/scalpArena/grade";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import { ALL_ARENA_PRACTICE, arenaPracticeLabel, matchesArenaPractice } from "@/src/lib/rextora/scalpArena/practice";
import { ArenaPracticeFilters } from "./ArenaPracticeControls";
import type { ArenaV2Cue, ArenaHistoryItem } from "./ArenaV2App";
import { arenaDateTime, arenaIsoTime } from "@/components/rextora/scalpArena/arenaDisplay";

export type ArenaV2Page = "trade" | "journal" | "analytics" | "sessions" | "settings";

type LiveAccountingRow = {
  id: string;
  startedAt: string;
  endedAt: string | null;
  status: string;
  accounting?: null | {
    fills: Array<{ symbol: string; positionSide: string; tradeId: number; executedAt: number; quantity: number; price: number; realizedPnlUsdt: number; commissionAmount: number; commissionAsset: string; commissionUsdt: number | null; conversion: null | { source: string; price: number; tradeAt: number } }>;
    funding: Array<{ symbol: string; transactionId: number; time: number; amount: number; asset: string; status: "attributed" | "unresolved"; reason: string | null }>;
    grossRealizedPnlUsdt: number | null;
    commissionUsdt: number | null;
    fundingUsdt: number | null;
    netPnlUsdt: number | null;
    unresolvedCount: number;
    unresolvedReasons: string[];
    reconciledAt: string;
  };
};

function accountingMoney(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value)
    ? "미확정"
    : `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 8 }).format(value)} USDT`;
}

function originalCommissionAssets(fills: NonNullable<LiveAccountingRow["accounting"]>["fills"]): string {
  const totals = new Map<string, number>();
  for (const fill of fills) totals.set(fill.commissionAsset, (totals.get(fill.commissionAsset) ?? 0) + fill.commissionAmount);
  return totals.size ? [...totals].map(([asset, amount]) => `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 8 }).format(amount)} ${asset}`).join(" · ") : "기록 없음";
}

export function ArenaV2SecondaryViews({
  page,
  view,
  now,
  grade,
  history,
  cue,
  onAct,
  onEnd,
  onStart,
  onOpenSettings,
  onRefreshHistory,
}: {
  page: Exclude<ArenaV2Page, "trade" | "settings">;
  view: ArenaView;
  now: number;
  grade: ArenaGrade | null;
  history: ArenaHistoryItem[];
  cue: ArenaV2Cue;
  onAct: (body: Record<string, unknown>) => void;
  onEnd: () => void;
  onStart: () => void;
  onOpenSettings: (tab: "trading" | "environment") => void;
  onRefreshHistory: () => void;
}) {
  const [filter, setFilter] = useState(ALL_ARENA_PRACTICE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [journalFilter, setJournalFilter] = useState(INITIAL_JOURNAL_FILTER);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [liveSessions, setLiveSessions] = useState<LiveAccountingRow[] | null>(null);
  const [liveAccountingMessage, setLiveAccountingMessage] = useState<string | null>(null);
  const [reconcilingSessionId, setReconcilingSessionId] = useState<string | null>(null);
  useEffect(() => {
    if (page !== "journal") return;
    let cancelled = false;
    const load = async () => {
      setLiveSessions(null);
      setLiveAccountingMessage(null);
      try {
        const response = await fetch("/api/rextora/scalp-arena/live-session?history=1", { cache: "no-store" });
        const payload = await response.json() as { data?: { sessions?: LiveAccountingRow[] }; error?: string };
        if (!response.ok || !Array.isArray(payload.data?.sessions)) throw new Error(payload.error ?? "Live 정산 기록을 불러오지 못했습니다.");
        if (!cancelled) setLiveSessions(payload.data.sessions);
      } catch (error) {
        if (!cancelled) {
          setLiveSessions([]);
          setLiveAccountingMessage(error instanceof Error ? error.message : "Live 정산 기록을 불러오지 못했습니다.");
        }
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [page]);

  const reconcileLiveAccounting = async (sessionId: string) => {
    if (reconcilingSessionId) return;
    setReconcilingSessionId(sessionId);
    setLiveAccountingMessage(null);
    try {
      const response = await fetch("/api/rextora/scalp-arena/live-session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "reconcile_accounting", sessionId }),
      });
      const payload = await response.json() as { data?: { session?: LiveAccountingRow }; error?: string };
      if (!response.ok || !payload.data?.session) throw new Error(payload.error ?? "Binance 읽기 전용 정산 대사를 완료하지 못했습니다.");
      const reconciledSession = payload.data.session;
      setLiveSessions((current) => current ? current.map((item) => item.id === sessionId ? reconciledSession : item) : [reconciledSession]);
      setLiveAccountingMessage("거래소 읽기 전용 이력을 대사했습니다. 비용이 불완전하거나 귀속이 모호하면 최종 순손익은 미확정으로 유지됩니다.");
    } catch (error) {
      setLiveAccountingMessage(error instanceof Error ? error.message : "Binance 읽기 전용 정산 대사를 완료하지 못했습니다.");
    } finally {
      setReconcilingSessionId(null);
    }
  };
  const currentId = view.session.id;
  const archives = history.filter((item) => item.session.id !== currentId);
  const candidates = [{ view, grade }, ...archives.map((item) => ({ view: item, grade: item.grade }))]
    .filter(({ view }) => matchesArenaPractice(view.session.mode, view.session.practice, filter));
  const selected = candidates.find((item) => item.view.session.id === selectedId) ?? candidates[0];
  const scope = <div className="v2-settings-content v2-practice-scope" data-testid="arena-record-scope">
    <ArenaPracticeFilters value={filter} onChange={setFilter} />
    {selected ? <div className="arena-filters v2-practice-options">
      <label>표시 세션
        <select aria-label="표시 세션" value={selected.view.session.id} onChange={(event) => { setSelectedId(event.target.value); setJournalFilter(INITIAL_JOURNAL_FILTER); }}>
          {candidates.map(({ view: candidate }) => (
            <option key={candidate.session.id} value={candidate.session.id}>
              {candidate.session.id === currentId ? "현재 · " : ""}{arenaDateTime(candidate.session.startedAt)}
            </option>
          ))}
        </select>
      </label>
      <p>{arenaPracticeLabel(selected.view.session.mode, selected.view.session.practice)}</p>
    </div> : <p className="arena-empty" role="status">선택한 분류에 해당하는 세션이 없습니다.</p>}
  </div>;
  const filterCount = Object.values(filter).filter((value) => value !== "all").length
    + Object.values(journalFilter).filter((value) => value !== "all").length + (selected && selected.view.session.id !== currentId ? 1 : 0);
  if (page === "journal") return <section className="arena-v2-secondary" aria-labelledby="v2-journal-title" data-testid="arena-v2-journal">
    <PageHeading eyebrow="기록" title="거래 기록" copy="Paper 기록과 별도 보관된 Live 거래소 회계를 확인합니다." />
    <button type="button" className="v2-button v2-journal-filter-toggle" aria-expanded={filtersOpen} aria-controls="arena-journal-filters" onClick={() => setFiltersOpen(!filtersOpen)}>필터 <span>{filterCount}개 적용</span></button>
    <div id="arena-journal-filters" className="v2-journal-filter-panel" data-expanded={filtersOpen}>
      {scope}
      {selected ? <ArenaJournalFilters trades={selected.view.session.closed} value={journalFilter} onChange={setJournalFilter} /> : null}
    </div>
    {selected ? <ArenaJournalView key={selected.view.session.id} view={selected.view} filter={journalFilter}
      candles={selected.view.session.candles[selected.view.session.selectedSymbol] ?? []}
      onSelectSymbol={(symbol) => { if (selected.view.session.id === currentId) onAct({ action: "configure", selectedSymbol: symbol }); }} /> : null}
    <details className="v2-live-account-risk" data-testid="arena-live-accounting-journal">
      <summary>Live 거래소 회계 · Paper 장부와 분리</summary>
      <p>Binance에서 확인한 Arena 소유 주문·체결만 표시합니다. 계좌 전체 PnL과 외부 포지션은 포함하지 않습니다.</p>
      {liveSessions == null ? <p role="status">저장된 Live 세션 회계 불러오는 중…</p> : liveSessions.length === 0 ? <p>{liveAccountingMessage ?? "저장된 Live 세션이 없습니다."}</p> : liveSessions.map((item) => <details key={item.id} data-testid="arena-live-accounting-session">
        <summary>{arenaDateTime(Date.parse(item.startedAt))} · {item.status === "ended" ? "종료" : item.status === "recovery_required" ? "복구 확인 필요" : "진행 중"}</summary>
        <button className="v2-button" type="button" disabled={reconcilingSessionId != null} onClick={() => void reconcileLiveAccounting(item.id)}>{reconcilingSessionId === item.id ? "Binance 기록 확인 중…" : "Binance 읽기 전용 기록 대사"}</button>
        {item.accounting ? <>
          <dl className="v2-live-account-metrics">
            <div><dt>실현 손익</dt><dd>{accountingMoney(item.accounting.grossRealizedPnlUsdt)}</dd></div>
            <div><dt>수수료 결제 자산</dt><dd>{originalCommissionAssets(item.accounting.fills)}</dd></div>
            <div><dt>USDT 환산 수수료</dt><dd>{accountingMoney(item.accounting.commissionUsdt)}</dd></div>
            <div><dt>펀딩비</dt><dd>{accountingMoney(item.accounting.fundingUsdt)}</dd></div>
            <div><dt>최종 순손익</dt><dd>{accountingMoney(item.accounting.netPnlUsdt)}</dd></div>
            <div><dt>정산 상태</dt><dd>{item.accounting.netPnlUsdt == null ? `미확정 · 미해결 ${item.accounting.unresolvedCount}건` : "조회된 세션 이력 대사 완료"}</dd></div>
          </dl>
          <ul aria-label="Live 체결별 회계 상세">{item.accounting.fills.map((fill) => <li key={`${fill.symbol}:${fill.tradeId}`}>
            {fill.symbol} · {fill.positionSide} · {fill.quantity} @ {fill.price} · 실현 손익 {accountingMoney(fill.realizedPnlUsdt)} · 수수료 {fill.commissionAmount} {fill.commissionAsset}
            {fill.commissionUsdt == null ? " · USDT 환산 미해결" : ` · ${fill.commissionUsdt} USDT 환산`}
            {fill.conversion ? ` · 과거 환산 시각 ${new Date(fill.conversion.tradeAt).toLocaleString("ko-KR")}` : ""}
          </li>)}</ul>
          <ul aria-label="Live 펀딩별 회계 상세">{item.accounting.funding.map((funding) => <li key={funding.transactionId}>
            {funding.symbol || "심볼 미상"} · {funding.status === "attributed" ? "Arena 귀속" : "미해결"} · {funding.amount} {funding.asset}{funding.reason ? ` · ${funding.reason}` : ""}
          </li>)}</ul>
          {item.accounting.unresolvedReasons.length ? <ul role="alert" aria-label="Live 정산 미해결 사유">{item.accounting.unresolvedReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
        </> : <p>이 Live 세션은 아직 Binance 거래소 이력으로 정산되지 않았습니다.</p>}
      </details>)}
      {liveAccountingMessage ? <p role="status">{liveAccountingMessage}</p> : null}
    </details>
  </section>;

  if (page === "analytics") return <section className="arena-v2-secondary" aria-labelledby="v2-analytics-title" data-testid="arena-v2-analytics">
    <PageHeading eyebrow="분석" title="성과 분석" copy="선택한 세션의 통계입니다. 서로 다른 시세·방식의 계좌 곡선은 합치지 않으며, 수익성이 검증되지 않았습니다." />
    {scope}
    {selected ? <ArenaAnalyticsView
      key={selected.view.session.id}
      view={selected.view}
      now={selected.view.session.endedAt ?? now}
      grade={selected.grade ?? undefined}
      onEnd={selected.view.session.id === currentId && view.session.status === "running" ? onEnd : undefined}
      onHistory={onRefreshHistory}
      history={candidates.filter((item) => item.view.session.id !== currentId)
        .map((item) => ({ id: item.view.session.id, equity: item.view.equity, grade: item.grade?.grade ?? "기록 없음" }))}
    /> : null}
  </section>;

  return <section className="arena-v2-secondary" aria-labelledby="v2-sessions-title" data-testid="arena-v2-sessions">
    <PageHeading eyebrow="세션 보관" title="세션 기록" copy="이 사용자에게 저장된 모의 세션의 요약과 실제 결과를 확인합니다." action={<button className="v2-button" type="button" onClick={onRefreshHistory}>기록 새로고침</button>} />
    <div className="v2-session-list">
      <article className="v2-session-row is-current" data-testid="arena-v2-current-session" data-cue={cue?.type === "end" ? "end" : ""}>
        <span className="v2-session-art"><ArenaArtwork name="session" /></span>
        <div className="v2-session-copy"><small>현재 세션 · {arenaPracticeLabel(view.session.mode, view.session.practice)}</small><strong><time dateTime={arenaIsoTime(view.session.startedAt)} data-time-ms={view.session.startedAt}>{arenaDateTime(view.session.startedAt)}</time></strong><span>{view.session.closed.length}건 청산 · {view.session.skips.length}건 관망 · 상태 {view.session.status === "ended" ? "종료" : "진행 중"}</span></div>
        <div className="v2-session-equity"><small>세션 순손익</small><strong data-tone={view.netPnl === 0 ? "flat" : view.netPnl > 0 ? "positive" : "negative"}>{view.netPnl > 0 ? "+" : ""}{view.netPnl.toFixed(2)} USDT</strong></div>
        {view.session.status === "running" ? <button type="button" className="v2-button v2-session-new-button" onClick={onEnd}>세션 종료</button> : null}
        {view.session.status === "ended" ? <button type="button" className="v2-button v2-session-new-button" onClick={onStart}>새 세션 시작</button> : null}
        {view.session.status === "ended" && grade ? <details className="v2-session-result-disclosure"><summary>결과 보기</summary><ArenaSessionResult session={view.session} equity={view.equity} netPnl={view.netPnl} grade={grade} /></details> : null}
      </article>
      {archives.length === 0 ? <div className="v2-empty-state"><ArenaArtwork name="empty-position" /><strong>저장된 이전 세션이 없습니다</strong><span>세션을 종료하면 이 목록에서 결과를 다시 확인할 수 있습니다.</span></div> : archives.map((item) => (
        <article className="v2-session-row" key={`${item.session.id}-${item.session.startedAt}`} data-testid="arena-v2-history-item">
          <span className="v2-session-art"><ArenaArtwork name="session" /></span>
          <div className="v2-session-copy"><small>저장된 세션 · {arenaPracticeLabel(item.session.mode, item.session.practice)}</small><strong><time dateTime={arenaIsoTime(item.session.startedAt)} data-time-ms={item.session.startedAt}>{arenaDateTime(item.session.startedAt)}</time></strong><span>{item.session.closed.length}건 청산 · {item.session.skips.length}건 관망</span></div>
          <div className="v2-session-equity"><small>기록 평가액</small><strong>{item.equity.toFixed(2)} USDT</strong></div>
          <details className="v2-session-result-disclosure"><summary>저장된 결과 보기</summary><ArenaSessionResult session={item.session} equity={item.equity} netPnl={item.netPnl} grade={item.grade} /></details>
        </article>
      ))}
    </div>
    <footer className="v2-session-footer"><button type="button" className="v2-text-action" onClick={() => onOpenSettings("trading")}>현재 세션 설정 <span aria-hidden="true">↗</span></button><span className="v2-unvalidated-note">실험용 가상 운용 기록이며 수익성이 검증되지 않았습니다.</span></footer>
    <span className="v2-visually-hidden" aria-live="polite">{cue?.type ? `최근 세션 이벤트: ${cue.type}` : ""}</span>
  </section>;
}

function PageHeading({ eyebrow, title, copy, action }: { eyebrow: string; title: string; copy: string; action?: ReactNode }) {
  return <header className="v2-page-heading"><div><span className="v2-eyebrow">{eyebrow}</span><h1>{title}</h1><p>{copy}</p></div>{action}</header>;
}
