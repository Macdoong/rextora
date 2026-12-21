# Cryptocurrency Icon Asset Provenance

- **Source Package**: `cryptocurrency-icons` (`v0.18.1`)
- **Upstream Repository**: `https://github.com/atomiclabs/cryptocurrency-icons` (originally created by `spothq/cryptocurrency-icons`)
- **License**: **CC0-1.0 Universal (Public Domain Dedication)** — full legal text preserved in [`LICENSE.md`](./LICENSE.md).
- **Redistribution & Usage Permissions**: CC0-1.0 waives copyright and related rights in the vector SVG artwork worldwide, allowing local hosting, bundling, resizing, and display without third-party runtime CDN requests.
- **Trademark Notice**: CC0-1.0 applies to the icon artwork only and does **not** grant trademark rights. Underlying cryptocurrency names, project marks, and brand logos remain the trademarks of their respective holders and are used strictly as nominative asset identifiers in market tables and charts.
- **Resolution & Fallback Policy**: Icons are resolved locally via `src/lib/rextora/market/cryptoIconRegistry.ts` using canonical instrument metadata (`baseAsset`, `quoteAsset`, `marketType`) against `manifest.json`. Assets absent from the manifest or known to collide with unrelated historical tickers (e.g., `ACT`) fall back to a neutral geometric fallback SVG rather than fabricating an official logo.
