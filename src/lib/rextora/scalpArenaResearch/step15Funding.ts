import { roundMoney } from "../scalpArena/money";

export interface FundingEvent {
  timeMs: number;
  rate: number;
}

function asMillis(stamp: number): number {
  if (stamp > 1e14) return Math.floor(stamp / 1000);
  if (stamp > 1e11) return Math.floor(stamp);
  return Math.floor(stamp * 1000);
}

/** Binance monthly funding CSV. The file's own timestamps are the schedule. */
export function parseFundingCsv(text: string): FundingEvent[] {
  const events: FundingEvent[] = [];
  let timeIndex = 0;
  let rateIndex = 1;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cells = trimmed.split(",");
    const header = trimmed.toLowerCase();
    if (header.includes("calc_time") || header.includes("funding")) {
      const timeAt = cells.findIndex((cell) => /time/i.test(cell));
      const rateAt = cells.findIndex((cell) => /rate/i.test(cell));
      if (timeAt >= 0) timeIndex = timeAt;
      if (rateAt >= 0) rateIndex = rateAt;
      continue;
    }
    let stamp = Number(cells[timeIndex]);
    let rate = Number(cells[rateIndex]);
    if (cells.length >= 3 && stamp > 1e11 && Math.abs(Number(cells[1])) >= 1 && Math.abs(Number(cells[1])) <= 24 && Math.abs(Number(cells[2])) < 0.05) {
      stamp = Number(cells[0]);
      rate = Number(cells[2]);
    }
    if (!Number.isFinite(stamp) || !Number.isFinite(rate)) continue;
    if (Math.abs(rate) > 0.05) continue;
    events.push({ timeMs: asMillis(stamp), rate });
  }
  events.sort((left, right) => left.timeMs - right.timeMs);
  return events;
}

export function fundingForHold(input: {
  side: "long" | "short";
  notional: number;
  openedAt: number;
  closedAt: number | null;
  events: FundingEvent[] | null;
}): { paid: number; complete: boolean; crossings: number } {
  if (input.events == null) return { paid: 0, complete: false, crossings: 0 };
  const end = input.closedAt ?? Number.POSITIVE_INFINITY;
  let paid = 0;
  let crossings = 0;
  for (const event of input.events) {
    if (event.timeMs <= input.openedAt || event.timeMs > end) continue;
    crossings += 1;
    const signed = input.side === "long" ? event.rate : -event.rate;
    paid += input.notional * signed;
  }
  return { paid: roundMoney(paid), complete: true, crossings };
}
