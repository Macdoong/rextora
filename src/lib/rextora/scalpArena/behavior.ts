import { accountNet, holdMs, tradeFees } from "./journal";
import { roundMoney } from "./money";
import type { ClosedTrade } from "./types";

export interface BehaviorFinding {
  id: string;
  count: number;
  detail: string;
}

const QUICK_REENTRY_MS = 120_000;
const SHORT_MANUAL_MS = 15_000;
const BURST_GAP_MS = 60_000;
const BURST_COUNT = 3;

/**
 * 기록으로 셀 수 있는 행동만 반환합니다.
 * 감정, 의도, 좋은 판단, 나쁜 판단은 추정하지 않습니다.
 */
export function analyzeBehavior(trades: ClosedTrade[]): BehaviorFinding[] {
  const ordered = [...trades].sort((a, b) => a.closedAt - b.closedAt || a.openedAt - b.openedAt);
  if (ordered.length === 0) return [];
  const findings: BehaviorFinding[] = [];

  let burst = 0;
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (!previous || !current) continue;
    if (current.symbol === previous.symbol && current.openedAt - previous.closedAt >= 0 && current.openedAt - previous.closedAt < BURST_GAP_MS) {
      burst += 1;
    }
  }
  if (burst >= BURST_COUNT) {
    findings.push({
      id: "frequent-reentry",
      count: burst,
      detail: `같은 종목을 직전 청산 후 ${BURST_GAP_MS / 1000}초 안에 다시 연 횟수 ${burst}회. ${BURST_COUNT}회 이상일 때만 표시합니다.`,
    });
  }

  let afterLoss = 0;
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (!previous || !current) continue;
    if (accountNet(previous) < 0 && current.symbol === previous.symbol && current.openedAt - previous.closedAt >= 0 && current.openedAt - previous.closedAt <= QUICK_REENTRY_MS) {
      afterLoss += 1;
    }
  }
  if (afterLoss > 0) {
    findings.push({
      id: "reentry-after-loss",
      count: afterLoss,
      detail: `손실 청산 뒤 ${QUICK_REENTRY_MS / 1000}초 안에 같은 종목을 다시 연 횟수 ${afterLoss}회.`,
    });
  }

  let lossRun = 0;
  let longestLoss = 0;
  for (const trade of ordered) {
    if (accountNet(trade) < 0) {
      lossRun += 1;
      longestLoss = Math.max(longestLoss, lossRun);
    } else lossRun = 0;
  }
  if (longestLoss >= 2) {
    findings.push({
      id: "consecutive-losses",
      count: longestLoss,
      detail: `계좌 순손익이 연속으로 음수인 최장 구간 ${longestLoss}회.`,
    });
  }

  let sizeUp = 0;
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (!previous || !current) continue;
    if (accountNet(previous) < 0 && current.margin > previous.margin) sizeUp += 1;
  }
  if (sizeUp > 0) {
    findings.push({
      id: "larger-after-loss",
      count: sizeUp,
      detail: `직전 거래가 손실일 때 다음 증거금이 더 컸던 횟수 ${sizeUp}회.`,
    });
  }

  const holds = ordered.map(holdMs).filter((value): value is number => value != null);
  if (holds.length > 0) {
    const average = holds.reduce((sum, value) => sum + value, 0) / holds.length;
    findings.push({
      id: "hold-duration",
      count: holds.length,
      detail: `청산 ${holds.length}건의 평균 보유 ${Math.round(average / 1000)}초.`,
    });
  }

  const shortManual = ordered.filter((trade) => trade.reason === "manual" && (holdMs(trade) ?? Number.POSITIVE_INFINITY) < SHORT_MANUAL_MS);
  if (shortManual.length > 0) {
    findings.push({
      id: "short-manual-exit",
      count: shortManual.length,
      detail: `직접 청산 중 보유가 ${SHORT_MANUAL_MS / 1000}초보다 짧은 거래 ${shortManual.length}건. 좋거나 나쁜 판단으로 분류하지 않습니다.`,
    });
  }

  const fees = ordered.reduce((sum, trade) => sum + tradeFees(trade), 0);
  const grossAbs = ordered.reduce((sum, trade) => sum + Math.abs(trade.grossPnl), 0);
  findings.push({
    id: "fee-burden",
    count: ordered.length,
    detail: grossAbs > 0
      ? `수수료 합계 ${roundMoney(fees)} USDT. 가격 손익 절대값 대비 ${(fees / grossAbs).toFixed(2)}배.`
      : `수수료 합계 ${roundMoney(fees)} USDT. 가격 손익이 없어 비용 비율은 계산하지 않습니다.`,
  });

  const longNet = roundMoney(ordered.filter((trade) => trade.side === "long").reduce((sum, trade) => sum + accountNet(trade), 0));
  const shortNet = roundMoney(ordered.filter((trade) => trade.side === "short").reduce((sum, trade) => sum + accountNet(trade), 0));
  const longCount = ordered.filter((trade) => trade.side === "long").length;
  const shortCount = ordered.filter((trade) => trade.side === "short").length;
  findings.push({
    id: "side-split",
    count: ordered.length,
    detail: `롱 ${longCount}건 ${longNet} USDT, 숏 ${shortCount}건 ${shortNet} USDT.`,
  });

  const bySymbol = new Map<string, number>();
  for (const trade of ordered) bySymbol.set(trade.symbol, roundMoney((bySymbol.get(trade.symbol) ?? 0) + accountNet(trade)));
  const symbolText = [...bySymbol.entries()].map(([symbol, net]) => `${symbol} ${net} USDT`).join(", ");
  if (symbolText) {
    findings.push({ id: "symbol-split", count: bySymbol.size, detail: symbolText });
  }

  const positive = ordered.map(accountNet).filter((value) => value > 0);
  if (positive.length > 0) {
    const total = positive.reduce((sum, value) => sum + value, 0);
    const best = Math.max(...positive);
    findings.push({
      id: "profit-concentration",
      count: positive.length,
      detail: total > 0 ? `이익 합계 중 가장 큰 한 건의 비중 ${((best / total) * 100).toFixed(1)}%.` : "이익 합계가 0이라 집중도를 계산하지 않습니다.",
    });
  }
  const negative = ordered.map(accountNet).filter((value) => value < 0).map((value) => Math.abs(value));
  if (negative.length > 0) {
    const total = negative.reduce((sum, value) => sum + value, 0);
    const worst = Math.max(...negative);
    findings.push({
      id: "loss-concentration",
      count: negative.length,
      detail: total > 0 ? `손실 절대값 중 가장 큰 한 건의 비중 ${((worst / total) * 100).toFixed(1)}%.` : "손실 합계가 0이라 집중도를 계산하지 않습니다.",
    });
  }
  return findings;
}
