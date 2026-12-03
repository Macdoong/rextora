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

export function ArenaJournalView({
  view,
  candles,
  onSelectSymbol,
}: {
  view: ArenaView;
  candles: CandleBar[];
  onSelectSymbol: (symbol: string) => void;
}) {
  const trades = useMemo(
    () => [...view.session.closed].sort((a, b) => b.closedAt - a.closedAt),
    [view.session.closed],
  );
  const [symbol, setSymbol] = useState("all");
  const [side, setSide] = useState("all");
  const [reason, setReason] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const symbols = [...new Set(trades.map((trade) => trade.symbol))];
  const reasons = [...new Set(trades.map((trade) => trade.reason))];
  const filtered = trades.filter((trade) => (
    (symbol === "all" || trade.symbol === symbol)
    && (side === "all" || trade.side === side)
    && (reason === "all" || trade.reason === reason)
  ));
  const selected = filtered.find((trade) => `${trade.id}-${trade.closedAt}` === selectedId) ?? null;
  return (
    <section className="arena-journal arena-material" data-testid="scalp-journal" aria-label="거래 기록">
      <header>
        <h2>거래 기록</h2>
        <p>시장 감시와 자동 보호는 이 화면에서도 계속됩니다. 없는 항목은 기록 없음입니다.</p>
      </header>
      <div className="arena-filters">
        <label>종목
          <select aria-label="종목 필터" value={symbol} onChange={(event) => setSymbol(event.target.value)}>
            <option value="all">전체</option>
            {symbols.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <label>방향
          <select aria-label="방향 필터" value={side} onChange={(event) => setSide(event.target.value)}>
            <option value="all">전체</option>
            <option value="long">롱</option>
            <option value="short">숏</option>
          </select>
        </label>
        <label>청산 이유
          <select aria-label="청산 이유 필터" value={reason} onChange={(event) => setReason(event.target.value)}>
            <option value="all">전체</option>
            {reasons.map((item) => <option key={item} value={item}>{closeReasonLabel(item)}</option>)}
          </select>
        </label>
      </div>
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
                  <td data-testid="arena-journal-practice">{arenaPracticeLabel(view.session.mode, trade.practice)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {selected ? <TradeDetail trade={selected} candles={candles} /> : null}
    </section>
  );
}

function TradeDetail({ trade, candles }: { trade: ClosedTrade; candles: CandleBar[] }) {
  return (
    <article data-testid="scalp-trade-detail">
      <h3>{trade.symbol} {trade.side === "long" ? "롱" : "숏"} · {closeReasonLabel(trade.reason)}</h3>
      <p>진입 {arenaDateTime(trade.openedAt)} · 청산 {arenaDateTime(trade.closedAt)}</p>
      <p>보유 {duration(holdMs(trade))}</p>
      <p>진입가 {textOrMissing(trade.entryPrice, 4)} · 청산가 {textOrMissing(trade.exitPrice, 4)}</p>
      <p>명목 {money(positionNotional(trade))} · 증거금 {money(trade.margin)} · 레버리지 {textOrMissing(trade.leverage)}</p>
      <p>가격 손익 {money(trade.grossPnl)} · 진입 수수료 {money(trade.entryFee)} · 청산 수수료 {money(trade.exitFee)} · 수수료 합계 {money(tradeFees(trade))}</p>
      <p>펀딩 {money(trade.funding)} · 청산 기록 손익 {money(trade.netPnl)} · 계좌 손익 {money(accountNet(trade))}</p>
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

export function reasonOption(reason: CloseReason): string {
  return closeReasonLabel(reason);
}
