import { getFuturesFundingIncomeReadOnly, getFuturesUserTradesReadOnly } from "../binance/binanceReadOnlyService";
import type { BinanceIncomeRecord, BinanceUserTrade } from "../binance/binanceTypes";

const ACCOUNTING_MAX_TRADE_PAGES_PER_WINDOW = 20;
const ACCOUNTING_MAX_FUNDING_REQUESTS = 32;

export async function readUserTradesRange(symbol: string, startTime: number, endTime: number) {
  const first = await getFuturesUserTradesReadOnly({ symbol, startTime, endTime, limit: 1000 });
  if (!first.ok || !first.data) return { trades: [] as BinanceUserTrade[], complete: false };
  const trades = new Map<number, BinanceUserTrade>(first.data.map((trade) => [trade.id, trade]));
  if (first.data.length < 1000) return { trades: [...trades.values()], complete: true };

  let lastId = Math.max(...first.data.map((trade) => trade.id));
  for (let page = 0; page < ACCOUNTING_MAX_TRADE_PAGES_PER_WINDOW; page += 1) {
    const next = await getFuturesUserTradesReadOnly({ symbol, fromId: lastId + 1, limit: 1000 });
    if (!next.ok || !next.data) return { trades: [...trades.values()], complete: false };
    let advanced = false;
    let beyondEnd = false;
    for (const trade of next.data) {
      if (trade.id > lastId) {
        lastId = Math.max(lastId, trade.id);
        advanced = true;
      }
      if (trade.time > endTime) beyondEnd = true;
      if (trade.time >= startTime && trade.time <= endTime) trades.set(trade.id, trade);
    }
    if (beyondEnd || next.data.length < 1000) return { trades: [...trades.values()], complete: true };
    if (!advanced) return { trades: [...trades.values()], complete: false };
  }
  return { trades: [...trades.values()], complete: false };
}

export async function readFundingRange(startTime: number, endTime: number, requestBudget: { used: number }) {
  const records: BinanceIncomeRecord[] = [];
  const read = async (start: number, end: number, depth: number): Promise<boolean> => {
    if (requestBudget.used >= ACCOUNTING_MAX_FUNDING_REQUESTS) return false;
    requestBudget.used += 1;
    const result = await getFuturesFundingIncomeReadOnly({ startTime: start, endTime: end, limit: 1000 });
    if (!result.ok || !result.data) return false;
    records.push(...result.data);
    if (result.data.length < 1000) return true;
    if (depth >= 20 || end - start <= 1) return false;
    const midpoint = Math.floor((start + end) / 2);
    const leftComplete = await read(start, midpoint, depth + 1);
    const rightComplete = await read(midpoint + 1, end, depth + 1);
    return leftComplete && rightComplete;
  };
  const complete = await read(startTime, endTime, 0);
  return { records, complete };
}
