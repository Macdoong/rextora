"use client";

import { useMemo, useState } from "react";
import { accountNet, holdMs, positionNotional, textOrMissing, tradeFees } from "@/src/lib/rextora/scalpArena/journal";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { CandleBar, ClosedTrade, CloseReason } from "@/src/lib/rextora/scalpArena/types";
import { arenaPracticeLabel } from "@/src/lib/rextora/scalpArena/practice";
import { closeReasonLabel } from "./arenaLabels";
import { arenaDateTime, arenaIsoTime } from "./arenaDisplay";

function money(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "기록 없음";
  return `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 4 }).format(value)} USDT`;
}

function duration(ms: number | null): string {
  if (ms == null) return "기록 없음";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}초`;
  return `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

function candleCovers(candles: CandleBar[], trade: ClosedTrade): boolean {
  if (candles.length === 0) return false;
  const first = candles[0]?.time ?? 0;
  const last = candles[candles.length - 1]?.time ?? 0;
  return trade.openedAt >= first && trade.closedAt <= last + 60_000;
}

export const INITIAL_JOURNAL_FILTER = { symbol: "all", side: "all", reason: "all" };
type JournalFilter = typeof INITIAL_JOURNAL_FILTER;

export function ArenaJournalFilters({ trades, value, onChange }: { trades: ClosedTrade[]; value: JournalFilter; onChange: (next: JournalFilter) => void }) {
  const symbols = [...new Set(trades.map((trade) => trade.symbol))];
  const reasons = [...new Set(trades.map((trade) => trade.reason))];
  return <div className="arena-filters v2-journal-fields">
    <label>종목<select aria-label="종목 필터" value={value.symbol} onChange={(e) => onChange({ ...value, symbol: e.target.value })}>
      <option value="all">전체</option>{symbols.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    <label>방향<select aria-label="방향 필터" value={value.side} onChange={(e) => onChange({ ...value, side: e.target.value })}>
      <option value="all">전체</option><option value="long">롱</option><option value="short">숏</option>
    </select></label>
    <label>청산 이유<select aria-label="청산 이유 필터" value={value.reason} onChange={(e) => onChange({ ...value, reason: e.target.value })}>
      <option value="all">전체</option>{reasons.map((item) => <option key={item} value={item}>{closeReasonLabel(item)}</option>)}
    </select></label>
  </div>;
}

export function ArenaJournalView({
  view,
  candles,
  onSelectSymbol,
  filter,
}: {
  view: ArenaView;
  candles: CandleBar[];
  onSelectSymbol: (symbol: string) => void;
  filter: JournalFilter;
}) {
  const trades = useMemo(
    () => [...view.session.closed].sort((a, b) => b.closedAt - a.closedAt),
    [view.session.closed],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { symbol, side, reason } = filter;
  const filtered = trades.filter((trade) => (
    (symbol === "all" || trade.symbol === symbol)
    && (side === "all" || trade.side === side)
    && (reason === "all" || trade.reason === reason)
  ));
  const selected = filtered.find((trade) => `${trade.id}-${trade.closedAt}` === selectedId) ?? null;
  return (
    <section className="arena-journal arena-material" data-testid="scalp-journal" aria-label="거래 기록">
      <p className="v2-journal-count" role="status">청산 기록 {filtered.length}건</p>
      {filtered.length === 0 ? <p className="arena-empty">조건에 맞는 청산 기록이 없습니다.</p> : null}
      <div className="arena-table-wrap">
        <table>
          <thead>
            <tr>
              <th>시각</th>
              <th>종목</th>
              <th>방향</th>
              <th>진입</th>
              <th>청산</th>
              <th>계좌 손익</th>
              <th>수수료</th>
              <th>보유</th>
              <th>이유</th>
              <th>모의 분류</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((trade) => {
              const id = `${trade.id}-${trade.closedAt}`;
              return (
                <tr key={id} className={selectedId === id ? "is-selected" : ""}>
                  <td><time dateTime={arenaIsoTime(trade.closedAt)} data-time-ms={trade.closedAt}>{arenaDateTime(trade.closedAt)}</time></td>
                  <td>{trade.symbol}</td>
                  <td>{trade.side === "long" ? "롱" : "숏"}</td>
                  <td>{textOrMissing(trade.entryPrice, 4)}</td>
                  <td>{textOrMissing(trade.exitPrice, 4)}</td>
                  <td>{money(accountNet(trade))}</td>
                  <td>{money(tradeFees(trade))}</td>
                  <td>{duration(holdMs(trade))}</td>
                  <td>
                    <button type="button" onClick={() => { setSelectedId(id); onSelectSymbol(trade.symbol); }}>
                      {closeReasonLabel(trade.reason)}
                    </button>
                  </td>
                  <td data-testid="arena-journal-practice">{trade.savedStrategy ? `저장 전략 · ${trade.savedStrategy.id} · ${trade.savedStrategy.paramsHash}` : arenaPracticeLabel(view.session.mode, trade.practice)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="v2-journal-cards" aria-label="청산 내역">
        {filtered.map((trade) => {
          const pnl = accountNet(trade);
          return <article className="v2-journal-card" key={`${trade.id}-${trade.closedAt}`} data-testid="arena-journal-card">
            <header><strong>{trade.symbol} <span>{trade.side === "long" ? "롱" : "숏"}</span></strong><strong data-tone={pnl > 0 ? "positive" : pnl < 0 ? "negative" : "flat"}>{pnl > 0 ? "+" : ""}{money(pnl)}</strong></header>
            <time dateTime={arenaIsoTime(trade.closedAt)}>{arenaDateTime(trade.closedAt)}</time>
            <dl><div><dt>진입가</dt><dd>{textOrMissing(trade.entryPrice, 4)}</dd></div><div><dt>청산가</dt><dd>{textOrMissing(trade.exitPrice, 4)}</dd></div><div><dt>청산 이유</dt><dd>{closeReasonLabel(trade.reason)}</dd></div></dl>
            <details><summary>거래 상세</summary>
              <p>{arenaPracticeLabel(view.session.mode, trade.practice)}</p>
              {trade.notional != null && trade.entryPrice > 0 && Number.isFinite(trade.notional) ? <p>진입 수량 환산 {textOrMissing(trade.notional / trade.entryPrice, 8)}</p> : null}
              <TradeDetail trade={trade} candles={view.session.candles[trade.symbol] ?? []} />
            </details>
          </article>;
        })}
      </div>
      {selected ? <div className="v2-desktop-trade-detail"><TradeDetail trade={selected} candles={candles} /></div> : null}
    </section>
  );
}

function TradeDetail({ trade, candles }: { trade: ClosedTrade; candles: CandleBar[] }) {
  return (
    <article data-testid="scalp-trade-detail">
      <h3>{trade.symbol} {trade.side === "long" ? "롱" : "숏"} · {closeReasonLabel(trade.reason)}</h3>
      {trade.savedStrategy ? <p>격리 저장 전략 · {trade.savedStrategy.id} · 버전 {trade.savedStrategy.version ?? "미기록"} · 설정 {trade.savedStrategy.paramsHash}</p> : null}
      <p>진입 {arenaDateTime(trade.openedAt)} · 청산 {arenaDateTime(trade.closedAt)}</p>
      <p>보유 {duration(holdMs(trade))}</p>
      <p>진입가 {textOrMissing(trade.entryPrice, 4)} · 청산가 {textOrMissing(trade.exitPrice, 4)}</p>
      <p>명목 {money(positionNotional(trade))} · 증거금 {money(trade.margin)} · 레버리지 {textOrMissing(trade.leverage)}</p>
      <p>가격 손익 {money(trade.grossPnl)} · 진입 수수료 {money(trade.entryFee)} · 청산 수수료 {money(trade.exitFee)} · 수수료 합계 {money(tradeFees(trade))}</p>
      <p>펀딩 {money(trade.funding)} · 청산 기록 손익 {money(trade.netPnl)} · 계좌 손익 {money(accountNet(trade))}</p>
      {trade.entryExecution || trade.exitExecution ? <>
        <h4>모의 체결 상세</h4>
        {trade.entryExecution ? <PaperExecutionDetail label="진입" order={trade.entryExecution} /> : null}
        {trade.exitExecution ? <PaperExecutionDetail label="청산" order={trade.exitExecution} /> : null}
        <p>스프레드와 호가 잔량 영향은 체결 가격에 반영되어 있으며, 별도 손익 차감으로 중복 계산하지 않습니다.</p>
        {[trade.entryExecution, trade.exitExecution].some((order) => order?.latencyPriceMovementCost != null) ? <p>지연 중 가격 이동 영향 (별도 손익 차감 없음) {money([trade.entryExecution?.latencyPriceMovementCost, trade.exitExecution?.latencyPriceMovementCost].filter((value): value is number => value != null).reduce((sum, value) => sum + value, 0))}. 이는 요청 시점 대비 모델 체결 시점의 호가 중앙값 변화 참고치이며 수수료·스프레드·호가 잔량 비용에 추가 차감하지 않습니다.</p> : null}
      </> : null}
      <p>진입 점수 {textOrMissing(trade.entryObservation?.score, 4)} · 호가 압력 {textOrMissing(trade.entryObservation?.pressure, 4)} · 변동성 {textOrMissing(trade.entryObservation?.volatility, 4)}</p>
      <p>비용 {trade.entryObservation?.costBps == null ? "기록 없음" : `${trade.entryObservation.costBps.toFixed(2)} bp`}</p>
      <p>시장 상태 {trade.entryObservation?.condition ?? "기록 없음"}</p>
      <p>유리한 움직임 {textOrMissing(trade.favorableExcursionBps, 2)} bp · 불리한 움직임 {textOrMissing(trade.adverseExcursionBps, 2)} bp</p>
      <p>{trade.favorableExcursionBps == null ? "저장된 가격 경로가 없어 움직임을 계산하지 않았습니다." : "움직임은 보유 중 기록된 가격입니다. 그 가격에 청산했다고 보지 않습니다."}</p>
      <p>{candleCovers(candles, trade) ? "현재 차트의 캔들 구간에 이 거래 시각이 포함됩니다." : "현재 캔들에는 이 거래 시각이 없습니다."}</p>
      <p>{trade.fillNote}</p>
    </article>
  );
}

function PaperExecutionDetail({ label, order }: { label: string; order: NonNullable<ClosedTrade["entryExecution"]> }) {
  const lifecycle = order.transitions.map((item) => item.status).join(" → ");
  const fills = order.fills.map((fill) => `${fill.quantity.toPrecision(7)} @ ${textOrMissing(fill.price, 6)}`).join(", ");
  return <div data-testid="arena-paper-execution-detail">
    <p>{label} 상태 {lifecycle} · 요청 {textOrMissing(order.requestedQuantity, 8)} · 체결 {textOrMissing(order.executedQuantity, 8)} · 잔량 {textOrMissing(order.remainingQuantity, 8)}</p>
    <p>기준 매수/매도 {textOrMissing(order.referenceBid, 6)} / {textOrMissing(order.referenceAsk, 6)} · 평균 체결 {textOrMissing(order.averagePrice, 6)}</p>
    <p>스프레드 비용 {money(order.spreadCost)} · 호가 잔량 영향 {money(order.depthSlippage)} · 관측 유동성 {textOrMissing(order.availableLiquidity, 8)}</p>
    <p>체결 지연 {order.modeledLatencyMs == null ? "모델 미적용 · 같은 시점 호가" : `${order.modeledLatencyMs}ms (시뮬레이션 가정)`} · 호가 시각 {arenaDateTime(order.marketSnapshotAt)}</p>
    {fills ? <p>개별 체결 {fills}</p> : null}
    {order.reason ? <p>{order.reason}</p> : null}
  </div>;
}

export function reasonOption(reason: CloseReason): string {
  return closeReasonLabel(reason);
}
