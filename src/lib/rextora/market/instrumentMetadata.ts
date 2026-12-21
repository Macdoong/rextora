export type ExchangeMarketType =
  | "USDT_M_PERPETUAL"
  | "USDC_M_PERPETUAL"
  | "FUTURES_PERPETUAL";

export interface ExchangeInstrument {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  marketType: ExchangeMarketType;
  marketLabel: string;
  status: string;
  available: boolean;
  pricePrecision: number;
  tickSize: number | null;
  displayName: string;
}

export interface Ticker24hSnapshot {
  symbol: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  quoteVolume: number;
  observedAt: number;
}

export const KNOWN_ASSET_NAMES: Record<string, string> = {
  BTC: "Bitcoin",
  ETH: "Ethereum",
  SOL: "Solana",
  BNB: "BNB",
  XRP: "XRP",
  LINK: "Chainlink",
  AVAX: "Avalanche",
  DOGE: "Dogecoin",
  ADA: "Cardano",
  DOT: "Polkadot",
  ATOM: "Cosmos",
  SUI: "Sui",
  ARB: "Arbitrum",
  OP: "Optimism",
  APT: "Aptos",
  NEAR: "NEAR Protocol",
  UNI: "Uniswap",
  AAVE: "Aave",
  LTC: "Litecoin",
  BCH: "Bitcoin Cash",
  TRX: "TRON",
  ETC: "Ethereum Classic",
  FIL: "Filecoin",
  TIA: "Celestia",
  INJ: "Injective",
  TON: "Toncoin",
  WLD: "Worldcoin",
  PEPE: "Pepe",
  SHIB: "Shiba Inu",
};

export function resolveMarketType(quoteAsset: string): {
  marketType: ExchangeMarketType;
  marketLabel: string;
} {
  const quote = quoteAsset.toUpperCase();
  if (quote === "USDT") {
    return { marketType: "USDT_M_PERPETUAL", marketLabel: "USDⓈ-M 무기한 (USDT)" };
  }
  if (quote === "USDC") {
    return { marketType: "USDC_M_PERPETUAL", marketLabel: "USDⓈ-M 무기한 (USDC)" };
  }
  return { marketType: "FUTURES_PERPETUAL", marketLabel: `선물 무기한 (${quote || "PERP"})` };
}

export function normalizeCanonicalSymbol(input: string): string {
  const clean = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!clean) return "";
  if (/(USDT|USDC|BUSD|FDUSD)$/.test(clean) && clean.length >= 6) return clean;
  if (clean.length >= 2 && clean.length <= 6) return `${clean}USDT`;
  return clean;
}

export function buildFallbackInstrumentMeta(symbolInput: string): ExchangeInstrument {
  const symbol = normalizeCanonicalSymbol(symbolInput);
  const quoteAsset = symbol.endsWith("USDC") ? "USDC" : "USDT";
  const baseAsset =
    symbol.length > quoteAsset.length && symbol.endsWith(quoteAsset)
      ? symbol.slice(0, symbol.length - quoteAsset.length)
      : symbol;
  const { marketType, marketLabel } = resolveMarketType(quoteAsset);
  return {
    symbol,
    baseAsset,
    quoteAsset,
    marketType,
    marketLabel,
    status: "UNKNOWN",
    available: false,
    pricePrecision: baseAsset === "BTC" ? 1 : baseAsset === "XRP" ? 4 : 2,
    tickSize: null,
    displayName: KNOWN_ASSET_NAMES[baseAsset] ?? `${baseAsset}/${quoteAsset}`,
  };
}
