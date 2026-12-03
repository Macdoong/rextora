export const VISION_BASE = "https://data.binance.vision/data/futures/um";

export interface CatalogEntry {
  id: string;
  kind: string;
  url: string;
  suitableForFrozenBook: boolean;
  noteKo: string;
}

export function dailyCatalog(symbol: string, day: string): CatalogEntry[] {
  const file = `${symbol}`;
  return [
    {
      id: "klines-1m",
      kind: "klines",
      url: `${VISION_BASE}/daily/klines/${symbol}/1m/${file}-1m-${day}.zip`,
      suitableForFrozenBook: false,
      noteKo: "1분 캔들입니다. 호가 잔량은 없습니다.",
    },
    {
      id: "aggTrades",
      kind: "aggTrades",
      url: `${VISION_BASE}/daily/aggTrades/${symbol}/${file}-aggTrades-${day}.zip`,
      suitableForFrozenBook: false,
      noteKo: "집계 체결입니다. 호가를 복원하지 않습니다.",
    },
    {
      id: "trades",
      kind: "trades",
      url: `${VISION_BASE}/daily/trades/${symbol}/${file}-trades-${day}.zip`,
      suitableForFrozenBook: false,
      noteKo: "개별 체결입니다. 이번 가져오기 대상은 아닙니다.",
    },
    {
      id: "bookTicker",
      kind: "bookTicker",
      url: `${VISION_BASE}/daily/bookTicker/${symbol}/${file}-bookTicker-${day}.zip`,
      suitableForFrozenBook: true,
      noteKo: "최우선 호가 파일이 실제로 있을 때만 연구에 쓸 수 있습니다.",
    },
    {
      id: "bookDepth",
      kind: "bookDepth",
      url: `${VISION_BASE}/daily/bookDepth/${symbol}/${file}-bookDepth-${day}.zip`,
      suitableForFrozenBook: false,
      noteKo: "중간가격 대비 퍼센트 구간 잔량입니다. 최우선 호가나 상위 10호가가 아니라 기존 점수에 넣지 않습니다.",
    },
    {
      id: "metrics",
      kind: "metrics",
      url: `${VISION_BASE}/daily/metrics/${symbol}/${file}-metrics-${day}.zip`,
      suitableForFrozenBook: false,
      noteKo: "미결제약정 등이 들어 있는 일별 지표일 수 있습니다. 이번 점수에는 쓰지 않습니다.",
    },
    {
      id: "liquidationSnapshot",
      kind: "liquidation",
      url: `${VISION_BASE}/daily/liquidationSnapshot/${symbol}/${file}-liquidationSnapshot-${day}.zip`,
      suitableForFrozenBook: false,
      noteKo: "청산 스냅샷 경로입니다. 없으면 받지 않습니다.",
    },
  ];
}

export function fundingMonthUrl(symbol: string, month: string): string {
  return `${VISION_BASE}/monthly/fundingRate/${symbol}/${symbol}-fundingRate-${month}.zip`;
}
