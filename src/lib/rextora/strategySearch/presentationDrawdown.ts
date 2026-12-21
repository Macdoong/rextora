/** Display-only drawdown from an actual positive-start equity series. */
export function presentationDrawdown(equity: number[] | null): number[] | null {
  if (!equity || equity.length < 2 || !equity.every(Number.isFinite) || equity[0]! <= 0) return null;
  let peak = equity[0]!;
  let minimum = 0;
  let troughIndex = 0;
  const drawdowns = equity.map((value, index) => {
    peak = Math.max(peak, value);
    const dd = (value - peak) / peak;
    if (dd < minimum) { minimum = dd; troughIndex = index; }
    return dd;
  });
  if (drawdowns.length <= 30) return drawdowns;
  return [...new Set([
    ...Array.from({ length: 30 }, (_, i) => Math.round(i * (drawdowns.length - 1) / 29)),
    troughIndex,
  ])].sort((a,b) => a-b).map(i => drawdowns[i]!);
}
