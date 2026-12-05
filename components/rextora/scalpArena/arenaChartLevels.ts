export interface ArenaChartLevel {
  price: number;
  color: string;
  label: string;
}

const ENTRY = "#EDF0F8";
const TAKE_PROFIT = "#35D4AC";
const STOP = "#F47791";
const BREAKEVEN = "#E9BB77";
const TRAIL = "#A88BFF";

export function arenaOutOfRangeDirection(y: number | null, paneHeight: number): "up" | "down" | null {
  if (y == null || !Number.isFinite(y) || !Number.isFinite(paneHeight) || paneHeight <= 0) return null;
  return y < 0 ? "up" : y >= paneHeight ? "down" : null;
}

/** Chart levels for the open position only. A closed position removes every line. */
export function protectionChartLines(position: {
  entryPrice: number;
  tpPrice: number;
  slPrice: number;
  breakevenArmed: boolean;
  trailArmed: boolean;
  mark?: number | null;
} | null | undefined): ArenaChartLevel[] {
  if (!position) return [];
  const lines: ArenaChartLevel[] = [
    { price: position.entryPrice, color: ENTRY, label: "진입" },
    { price: position.tpPrice, color: TAKE_PROFIT, label: "익절" },
  ];
  if (position.mark != null && Number.isFinite(position.mark)) {
    lines.push({ price: position.mark, color: "#78A9E8", label: "청산 기준" });
  }
  if (position.trailArmed) {
    lines.push({ price: position.slPrice, color: TRAIL, label: "추적 손절" });
    return lines;
  }
  if (position.breakevenArmed) {
    lines.push({ price: position.slPrice, color: BREAKEVEN, label: "본전" });
    return lines;
  }
  lines.push({ price: position.slPrice, color: STOP, label: "손절" });
  return lines;
}
