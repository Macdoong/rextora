import iconManifest from "@/public/crypto-icons/manifest.json";

export interface CryptoIconManifestEntry {
  symbol: string;
  name: string;
  color: string;
}

export interface CanonicalAssetIdentity {
  /** Exchange full symbol, e.g. BTCUSDT or BTCUSDC. */
  symbol?: string | null;
  /** Authoritative base asset from exchangeInfo, e.g. BTC, ETH, LINK. */
  baseAsset?: string | null;
  /** Quote asset, e.g. USDT, USDC. */
  quoteAsset?: string | null;
  /** Exchange market type so Futures/Spot collisions never misresolve. */
  marketType?: string | null;
}

export interface ResolvedCryptoIcon {
  key: string;
  src: string;
  assetName: string;
  accentColor: string;
  provenance: "cryptocurrency-icons@0.18.1 (CC0-1.0)";
}

/**
 * Tickers in cryptocurrency-icons@0.18.1 whose historic project differs from
 * modern perpetual contracts with the same symbol, or meta entries (`GENERIC`).
 */
const COLLIDING_OR_META_SYMBOLS = new Set(["ACT", "GENERIC"]);

const MANIFEST_BY_SYMBOL = new Map<string, CryptoIconManifestEntry>();
for (const entry of iconManifest as CryptoIconManifestEntry[]) {
  const sym = entry.symbol.trim().toUpperCase();
  if (!sym || COLLIDING_OR_META_SYMBOLS.has(sym)) continue;
  MANIFEST_BY_SYMBOL.set(sym, { ...entry, symbol: sym });
}

const KNOWN_QUOTE_SUFFIXES = ["USDT", "USDC", "BUSD", "FDUSD", "USD", "BTC", "ETH"];

/**
 * Derive canonical base asset strictly from verified asset metadata first,
 * stripping known quote suffixes only when baseAsset was not supplied.
 */
export function extractCanonicalBaseAsset(identity: CanonicalAssetIdentity): string | null {
  const explicitBase = identity.baseAsset?.trim().toUpperCase();
  if (explicitBase) return explicitBase;

  const rawSymbol = identity.symbol?.trim().toUpperCase();
  if (!rawSymbol) return null;

  for (const quote of KNOWN_QUOTE_SUFFIXES) {
    if (rawSymbol.length > quote.length && rawSymbol.endsWith(quote)) {
      return rawSymbol.slice(0, rawSymbol.length - quote.length);
    }
  }
  return rawSymbol;
}

/**
 * Resolves a local verified SVG icon path using canonical instrument identity.
 * Never improvises icons for unknown, scaled-multiplier, or colliding tickers.
 */
export function resolveCryptoIcon(
  identity: CanonicalAssetIdentity,
): ResolvedCryptoIcon | null {
  const baseAsset = extractCanonicalBaseAsset(identity);
  if (!baseAsset) return null;

  // Ambiguous scaled contracts (e.g. 1000PEPE, 1000SHIB) and numeric prefixes
  // are kept honest with neutral fallback unless explicitly audited.
  if (/^\d+/.test(baseAsset)) return null;

  // Reject non-spot/futures synthetic namespaces if ever introduced.
  if (identity.marketType && !/PERPETUAL|SPOT|FUTURES/i.test(identity.marketType)) {
    return null;
  }

  const entry = MANIFEST_BY_SYMBOL.get(baseAsset);
  if (!entry) return null;

  const fileKey = entry.symbol.toLowerCase();
  return {
    key: fileKey,
    src: `/crypto-icons/${encodeURIComponent(fileKey)}.svg`,
    assetName: entry.name,
    accentColor: entry.color,
    provenance: "cryptocurrency-icons@0.18.1 (CC0-1.0)",
  };
}

export function getCryptoIconManifestCount(): number {
  return MANIFEST_BY_SYMBOL.size;
}
