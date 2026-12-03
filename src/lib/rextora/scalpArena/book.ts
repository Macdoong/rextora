export function assessBook(
  bids: Array<[number, number]>,
  asks: Array<[number, number]>,
): { ok: boolean; issue: string | null } {
  if (bids.length === 0 || asks.length === 0) {
    return { ok: false, issue: "호가가 비어 있습니다." };
  }
  for (let i = 1; i < bids.length; i += 1) {
    const prev = bids[i - 1];
    const row = bids[i];
    if (!prev || !row || row[0] > prev[0]) {
      return { ok: false, issue: "매수 호가 순서가 올바르지 않습니다." };
    }
  }
  for (let i = 1; i < asks.length; i += 1) {
    const prev = asks[i - 1];
    const row = asks[i];
    if (!prev || !row || row[0] < prev[0]) {
      return { ok: false, issue: "매도 호가 순서가 올바르지 않습니다." };
    }
  }
  const bestBid = bids[0]?.[0] ?? 0;
  const bestAsk = asks[0]?.[0] ?? 0;
  if (!(bestBid > 0) || !(bestAsk > 0) || bestBid >= bestAsk) {
    return { ok: false, issue: "매수 호가가 매도 호가와 교차했습니다." };
  }
  return { ok: true, issue: null };
}
