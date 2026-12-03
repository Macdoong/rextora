import type { ArenaSession } from "./types";
import { arenaEquity } from "./sessionEngine";

export interface ArenaGrade {
  grade: "S" | "A" | "B" | "C" | "D";
  score: number;
  disclaimer: string;
  criteria: string[];
  best: string;
  improve: string;
}

const DISCLAIMER = "게임 세션 등급입니다. 전문 트레이더 실력 인증이 아니며, 실전 수익성을 보증하지 않습니다.";

export function gradeArena(session: ArenaSession, now: number): ArenaGrade {
  const equity = arenaEquity(session, now);
  const returnPct = session.startingBalance > 0
    ? ((equity - session.startingBalance) / session.startingBalance) * 100
    : 0;
  const returnPoints = Math.max(-15, Math.min(15, returnPct));
  const drawdownPoints = -Math.min(30, session.maxDrawdownPct);
  const breachPoints = -10 * session.riskBreaches;
  const wins = session.closed.filter((trade) => trade.netPnl > 0);
  const losses = session.closed.filter((trade) => trade.netPnl < 0);
  const avgWin = wins.length ? wins.reduce((sum, trade) => sum + trade.netPnl, 0) / wins.length : 0;
  const avgLoss = losses.length ? Math.abs(losses.reduce((sum, trade) => sum + trade.netPnl, 0) / losses.length) : 0;
  const payoffPoints = avgWin > 0 && avgLoss > 0
    ? Math.max(-5, Math.min(10, (avgWin / avgLoss) * 5 - 5))
    : 0;
  const score = Math.round(Math.max(0, Math.min(100, 60 + returnPoints + drawdownPoints + breachPoints + payoffPoints)));
  const grade: ArenaGrade["grade"] = score >= 85 ? "S" : score >= 72 ? "A" : score >= 58 ? "B" : score >= 42 ? "C" : "D";
  const bestTrade = [...session.closed].sort((a, b) => b.netPnl - a.netPnl)[0];
  const worstTrade = [...session.closed].sort((a, b) => a.netPnl - b.netPnl)[0];
  return {
    grade,
    score,
    disclaimer: DISCLAIMER,
    criteria: [
      "시작 점수는 60점입니다. 거래 횟수는 점수를 올리지 않습니다.",
      "순수익률은 -15점에서 +15점까지입니다.",
      "최대 낙폭이 클수록 감점합니다.",
      "위험 한도를 넘긴 시도는 한 번당 10점 감점입니다.",
      "이익과 손실이 모두 있을 때만 평균 손익비를 반영합니다.",
      "관망은 감점하지 않습니다. 연승으로 주문 금액이 늘지 않습니다.",
    ],
    best: bestTrade
      ? `${bestTrade.symbol} ${bestTrade.side === "long" ? "롱" : "숏"} ${bestTrade.netPnl.toFixed(2)} USDT`
      : "청산된 거래가 없습니다.",
    improve: worstTrade && worstTrade.netPnl < 0
      ? `${worstTrade.symbol} 청산 손익 ${worstTrade.netPnl.toFixed(2)} USDT. 손절이 계획보다 불리한 호가에 체결될 수 있습니다.`
      : session.riskBreaches > 0
        ? "위험 한도를 넘긴 진입 시도가 있습니다."
        : "이번 세션에서 따로 집계된 손실 거래는 없습니다.",
  };
}
