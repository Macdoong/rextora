"use client";

import { accountNet, tradeFees } from "@/src/lib/rextora/scalpArena/journal";
import type { ArenaGrade } from "@/src/lib/rextora/scalpArena/grade";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import { closeReasonLabel } from "./arenaLabels";
import { arenaPnlTone } from "./arenaDisplay";

function money(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 }).format(value);
}

export function ArenaSessionResult({
  session,
  equity,
  netPnl,
  grade,
}: {
  session: ArenaView["session"];
  equity: number | null | undefined;
  netPnl: number | null | undefined;
  grade: ArenaGrade;
}) {
  const wins = session.closed.filter((trade) => accountNet(trade) > 0).length;
  const losses = session.closed.filter((trade) => accountNet(trade) < 0).length;
  const fees = session.closed.reduce((sum, trade) => sum + tradeFees(trade), 0);
  return (
    <section className="arena-result arena-result-in arena-material" data-testid="scalp-result" aria-labelledby="arena-result-title">
      <header className="arena-result-header">
        <div>
          <span className="arena-result-eyebrow">SESSION REVIEW</span>
          <h3 id="arena-result-title">세션 결과</h3>
        </div>
        <div className="arena-result-grade" aria-label={`기록 요약 등급 ${grade.grade}, ${grade.score}점`}>
          <span>기록 요약</span>
          <strong>{grade.grade}<small>{grade.score}점</small></strong>
        </div>
        <p className="arena-result-disclaimer">{grade.disclaimer}</p>
      </header>

      <div className="arena-result-metrics" aria-label="세션 계좌 요약">
        <div><span>시작 평가액</span><strong>{money(session.startingBalance)}</strong></div>
        <div><span>종료 평가액</span><strong>{money(equity)}</strong></div>
        <div data-tone={arenaPnlTone(netPnl)}><span>세션 순손익</span><strong>{money(netPnl)}</strong></div>
      </div>

      <div className="arena-result-curve">
        <div className="arena-result-section-heading"><div><span>ACCOUNT TRACE</span><h4>기록된 계좌 흐름</h4></div><small>{session.equityCurve.length}개 기록</small></div>
        <svg className="arena-equity" viewBox="0 0 240 64" role="img" aria-label="세션 중 기록된 계좌 변화">
          <polyline fill="none" stroke="currentColor" strokeWidth="2" points={session.equityCurve.map((point, index) => {
            const min = Math.min(...session.equityCurve.map((item) => item.equity));
            const max = Math.max(...session.equityCurve.map((item) => item.equity));
            const x = session.equityCurve.length === 1 ? 0 : (index / (session.equityCurve.length - 1)) * 240;
            const y = 60 - ((point.equity - min) / Math.max(max - min, 1)) * 56;
            return `${x},${y}`;
          }).join(" ")} />
        </svg>
      </div>

      <div className="arena-result-audit" aria-label="세션 집계">
        <div><span>승리</span><strong>{wins}</strong></div>
        <div><span>손실</span><strong>{losses}</strong></div>
        <div><span>관망</span><strong>{session.skips.length}</strong></div>
        <div><span>거래 비용</span><strong>{money(fees)}</strong></div>
        <div><span>최대 낙폭</span><strong>{session.maxDrawdownPct.toFixed(2)}%</strong></div>
        <div><span>위험 한도 위반</span><strong>{session.riskBreaches}회</strong></div>
      </div>

      <div className="arena-result-reflections">
        <article><span>좋았던 판단</span><p>{grade.best}</p></article>
        <article><span>다음에 살펴볼 점</span><p>{grade.improve}</p></article>
      </div>

      <div className="arena-result-trades">
        <div className="arena-result-section-heading"><div><span>TRADE JOURNAL</span><h4>청산 기록</h4></div><small>{session.closed.length}건</small></div>
        {session.closed.length === 0 ? <p className="arena-result-empty">기록된 청산 거래가 없습니다.</p> : (
          <ul>
            {session.closed.map((trade) => (
              <li key={`${trade.id}-${trade.closedAt}`}>
                <span><strong>{trade.symbol}</strong><small>{trade.side === "long" ? "롱" : "숏"} · {closeReasonLabel(trade.reason)}</small></span>
                <strong className={arenaPnlTone(accountNet(trade))}>{money(accountNet(trade))}</strong>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
