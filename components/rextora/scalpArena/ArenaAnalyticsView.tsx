"use client";

import { analyzeBehavior } from "@/src/lib/rextora/scalpArena/behavior";
import { accountNet } from "@/src/lib/rextora/scalpArena/journal";
import { arenaPerformance, profitFactorText } from "@/src/lib/rextora/scalpArena/performance";
import type { ArenaGrade } from "@/src/lib/rextora/scalpArena/grade";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { ClosedTrade } from "@/src/lib/rextora/scalpArena/types";
import { closeReasonLabel } from "./arenaLabels";
import { ArenaSessionResult } from "./ArenaSessionResult";
import { ArenaArtwork } from "./ArenaArtwork";
import { arenaDateTime } from "./arenaDisplay";

function money(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "계산 불가";
  return `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 }).format(value)} USDT`;
}

function duration(ms: number | null): string {
  if (ms == null) return "계산 불가";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}초`;
  return `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

function Bars({ rows }: { rows: Array<{ label: string; value: number; count: number }> }) {
  const max = Math.max(1, ...rows.map((row) => Math.abs(row.value)));
  if (rows.length === 0) return <p className="arena-empty">집계할 기록이 없습니다.</p>;
  return (
    <ul className="arena-bars">
      {rows.map((row) => (
        <li key={row.label}>
          <span>{row.label}</span>
          <span className="arena-bar"><i style={{ width: `${(Math.abs(row.value) / max) * 100}%` }} data-sign={row.value === 0 ? "flat" : row.value < 0 ? "down" : "up"} /></span>
          <strong>{row.count}건 · {money(row.value)}</strong>
        </li>
      ))}
    </ul>
  );
}

export function ArenaAnalyticsView({
  view,
  now,
  grade,
  onEnd,
  onHistory,
  history,
}: {
  view: ArenaView;
  now: number;
  grade?: ArenaGrade;
  onEnd?: () => void;
  onHistory: () => void;
  history: Array<{ id: string; equity: number; grade: string }>;
}) {
  const session = view.session;
  const stats = arenaPerformance({
    startingBalance: session.startingBalance,
    equity: view.equity,
    unrealized: view.unrealized,
    maxDrawdownPct: session.maxDrawdownPct,
    closed: session.closed,
  });
  const findings = analyzeBehavior(session.closed);
  const elapsed = Math.max(0, now - session.startedAt);
  const curve = session.equityCurve.filter((point) => Number.isFinite(point.equity));
  const min = curve.length ? Math.min(...curve.map((point) => point.equity)) : 0;
  const max = curve.length ? Math.max(...curve.map((point) => point.equity)) : 1;
  const points = curve.map((point, index) => {
    const x = curve.length === 1 ? 0 : (index / (curve.length - 1)) * 280;
    const y = 72 - ((point.equity - min) / Math.max(max - min, 1)) * 64;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const nets = session.closed.map(accountNet).filter((value) => Number.isFinite(value));
  return (
    <section className="arena-analytics arena-material" data-testid="scalp-performance" aria-label="성과 분석">
      <header>
        <h2>성과 분석</h2>
        <p>이 세션에 기록된 청산만 사용합니다. 과거 곡선을 만들어 넣지 않습니다.</p>
        {session.savedStrategy ? <p>격리 저장 전략 성과 · {session.savedStrategy.name} · {session.savedStrategy.paramsHash} · 가상 거래</p> : null}
      </header>
      <div className="arena-stat-grid">
        <Stat label="가상 계좌 평가액" value={money(stats.equity)} />
        <Stat label="세션 순손익" value={money(view.netPnl)} />
        <Stat label="완료 거래" value={stats.completed === 0 ? "없음" : `${stats.completed}건`} />
        <Stat label="승률" value={stats.winRate == null ? "계산 불가" : `${(stats.winRate * 100).toFixed(1)}%`} />
        <Stat label="기대값" value={money(stats.expectancy)} />
        <Stat label="손익비" value={profitFactorText(stats)} />
        <Stat label="최대 낙폭" value={stats.maxDrawdownPct == null ? "기록 없음" : `${stats.maxDrawdownPct.toFixed(2)}%`} />
        <Stat label="평균 보유" value={duration(stats.averageHoldMs)} />
        <Stat label="최장 이익 연속" value={`${stats.longestWinStreak}회`} />
        <Stat label="최장 손실 연속" value={`${stats.longestLossStreak}회`} />
        <Stat label="거래 비용" value={money(stats.fees)} />
        <Stat label="펀딩" value={money(stats.funding)} />
      </div>
      {stats.completed === 0 ? <p className="arena-empty">청산 거래가 없어 승률, 기대값, 손익비를 계산하지 않습니다.</p> : null}
      <h3>기록된 평가액</h3>
      {curve.length === 0 ? <p className="arena-empty">기록된 평가액이 없습니다.</p> : (
        <svg className="arena-equity" viewBox="0 0 280 80" role="img" aria-label="기록된 평가액">
          <polyline fill="none" stroke="currentColor" strokeWidth="2" points={points} />
        </svg>
      )}
      <h3>손익 분포</h3>
      <Bars rows={bucket(nets)} />
      <h3>종목</h3>
      <Bars rows={stats.bySymbol.map((row) => ({ label: row.key, value: row.accountNet, count: row.count }))} />
      <h3>롱과 숏</h3>
      <Bars rows={stats.bySide.map((row) => ({ label: row.key === "long" ? "롱" : "숏", value: row.accountNet, count: row.count }))} />
      <h3>청산 이유</h3>
      <Bars rows={stats.byReason.map((row) => ({ label: closeReasonLabel(row.key as ClosedTrade["reason"]), value: row.accountNet, count: row.count }))} />
      <h3>거래 비용</h3>
      <p>수수료 {money(stats.fees)} · 청산 계좌 손익 {money(stats.accountRealized)}</p>
      <section data-testid="scalp-behavior">
        <h3>기록된 행동</h3>
        {findings.length === 0 ? <p>집계할 청산 기록이 없습니다.</p> : (
          <ul>{findings.map((finding) => <li key={finding.id}>{finding.detail}</li>)}</ul>
        )}
        <p>손실 거래를 나쁜 결정으로, 이익 거래를 좋은 결정으로 부르지 않습니다.</p>
      </section>
      <section className="arena-session-box arena-material" data-testid="scalp-session">
        <h3 className="arena-session-heading"><ArenaArtwork name="session" className="arena-session-art" />세션</h3>
        <p>상태 {session.status === "ended" ? "종료" : "진행 중"} · 경과 {duration(elapsed)}</p>
        <p>시작 {arenaDateTime(session.startedAt)}</p>
        <p>청산 {session.closed.length}건 · 관망 {session.skips.length}건 · 위험 한도 {session.riskBreaches}회</p>
        <div className="arena-inline">
          {onEnd ? <button type="button" data-testid="scalp-end" onClick={onEnd}>세션 종료</button> : null}
          <button type="button" onClick={onHistory}>이전 세션</button>
        </div>
        {history.length ? (
          <ul data-testid="scalp-history">
            {history.map((item) => <li key={item.id}>{item.grade} · {item.equity}</li>)}
          </ul>
        ) : null}
        {session.status === "ended" && grade ? (
          <ArenaSessionResult session={session} equity={view.equity} netPnl={view.netPnl} grade={grade} />
        ) : null}
      </section>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function bucket(nets: number[]): Array<{ label: string; value: number; count: number }> {
  if (nets.length === 0) return [];
  const wins = nets.filter((value) => value > 0);
  const losses = nets.filter((value) => value < 0);
  const flats = nets.filter((value) => value === 0);
  return [
    { label: "이익", value: wins.reduce((sum, value) => sum + value, 0), count: wins.length },
    { label: "손실", value: losses.reduce((sum, value) => sum + value, 0), count: losses.length },
    { label: "본전", value: 0, count: flats.length },
  ].filter((row) => row.count > 0);
}
