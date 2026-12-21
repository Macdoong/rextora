"use client";

import { useState } from "react";
import {
  extractCanonicalBaseAsset,
  resolveCryptoIcon,
  type CanonicalAssetIdentity,
} from "@/src/lib/rextora/market/cryptoIconRegistry";

export interface CryptoAssetIconProps extends CanonicalAssetIdentity {
  size?: 20 | 22 | number;
  className?: string;
}

/**
 * Neutral geometric fallback icon rendered at exact `size x size` when an asset
 * is missing from the verified local CC0 manifest or fails image decoding.
 * Never fabricates an official logo or renders a circular border badge.
 */
function NeutralAssetFallback({
  size,
  label,
  className,
}: {
  size: number;
  label: string;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className ? `ws-v3-asset-icon ${className}` : "ws-v3-asset-icon"}
      data-icon-kind="neutral-fallback"
      data-asset-fallback={label}
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10.5" fill="rgba(160, 169, 184, 0.16)" />
      <polygon
        points="12,6.2 17.2,12 12,17.8 6.8,12"
        fill="none"
        stroke="#b0b9c7"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="1.6" fill="#d0d6e0" />
    </svg>
  );
}

export function CryptoAssetIcon({
  symbol,
  baseAsset,
  quoteAsset,
  marketType = "USDT_M_PERPETUAL",
  size = 20,
  className,
}: CryptoAssetIconProps) {
  const resolved = resolveCryptoIcon({ symbol, baseAsset, quoteAsset, marketType });
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const label = extractCanonicalBaseAsset({ symbol, baseAsset }) ?? symbol ?? "ASSET";

  if (!resolved || failedSrc === resolved.src) {
    return <NeutralAssetFallback size={size} label={label} className={className} />;
  }

  return (
    // Local static CC0 SVG served directly from /public/crypto-icons with identical fixed geometry
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={resolved.src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      decoding="async"
      draggable={false}
      data-icon-kind="verified-cc0"
      data-icon-key={resolved.key}
      className={className ? `ws-v3-asset-icon ${className}` : "ws-v3-asset-icon"}
      style={{ width: size, height: size }}
      onError={() => setFailedSrc(resolved.src)}
    />
  );
}
