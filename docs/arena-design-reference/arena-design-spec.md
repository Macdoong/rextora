# Rextora Arena — STEP 21-C design implementation specification

Status: owner approved the generated concept board in chat. This pack is a design reference, not an implemented Rextora release. Korean product UI; English implementation instructions. No changes to the user's repository have been made.

## 1. Reference precedence

1. `approved/arena-approved-board.png`: approved visual art direction, including violet crystalline geometry, dark layered surfaces, clear typographic hierarchy, chart + HUD + order panel, secondary-view composition. The three crops are extracts of the same board, not new designs.
2. `arena-desktop.png`, `arena-mobile-folded.png`, `arena-mobile-unfolded.png`: screenshots of the responsive HTML prototype at 1440×900, 390×844, 720×900. The unfolded portrait layout intentionally corrects the board's landscape presentation. `arena-mobile-compact.png` shows 360×568.
3. `arena-motion.html`: local, self-contained visual reference; open in Chrome, switch tabs, select symbols, press preview effect buttons. It does NOT connect to Binance, store records, trade, compute prices, invoke sound/haptics, or modify real settings. The chart is decorative SVG; never replace the real chart with it. Effect buttons are previews, not an order interface.
4. Existing code, actual state, and engine eligibility always take precedence over illustrative values and fictional UI in the images. The concept is not a functional specification. Do not implement unsupported timeframes (3m/5m/15m/1h in board), fabricated latency, made-up chart overlays, extra indicators, fictional account stats, or new trade rules. Use actual mode/source labels. The HUD is not calibrated probability.

## 2. Art direction and hierarchy

Premium precision trading terminal with restrained 2.5D crystalline violet details. Calm dark background; trading colors only for direction/status. Strong focal points: account value, selected symbol and price, trade availability, open position and immediate close. Decorative facets/glow used in branding, market HUD and session summaries; avoid continuous particle animation, widespread glow or card tilt during trading. Use a genuine hierarchy: background, workspace, elevated focus surface, overlay; not a grid of identical cards. Prefer original CSS/SVG over heavy 3D dependencies. Preserve actual chart in 2D. The board's crystalline brand motif is guidance; use existing Rextora identity and original licensed assets. No raster screenshot as entire UI background.

## 3. Tokens (CSS scoped to Arena)

| Token | Value |
|---|---|
| background | #090D17 |
| chart background | #0B1320 |
| surface low | #101827 |
| surface high | #192437 |
| border | #2B354B |
| main text | #EDF0F8 |
| secondary text | #A3ADC4 |
| violet accent | #A88BFF |
| long/positive | #35D4AC |
| short/negative | #F47791 |
| caution | #E9BB77 |
| panel radius | 12px |
| controls radius | 8px |
| elevation | inset 0 1px rgba(232,234,255,.05), 0 7px 18px rgba(0,0,0,.20) |
| hero surface | directional violet radial lighting on a restrained dark gradient |
| spacing | 4, 8, 12, 16, 24, 32px |

Typography: use existing locally available, licensed fonts; prefer Pretendard for Korean and Inter for Latin, with system fallbacks. Tabular numeric figures, stable digit widths and right-aligned financial values. Brand 18–22px/650–700; account 26–32px/650–700; market price 24–30px/650–700; headings 14–17px/600; body 13–15px; secondary 11–13px, no faint unreadable gray. Do not add externally loaded fonts without checking license and privacy. Prototype falls back to local fonts; no font files distributed.

## 4. Layout contracts

### Desktop ≥1101px
- Independent Arena shell. No existing Rextora icon rail, duplicated logo or global sidebar. Header 56–80px; brand left, Arena tabs center, `운영센터로 돌아가기` right. Header controls never wrap into a tall empty banner.
- Account band: equity, session net P&L, unrealized P&L, completed trades, source/mode connection. Use actual values. Compact single-line source note. Watchlist horizontal strip, 5 defaults and support for 8; overflow intentional only inside symbol strip.
- Workspace: chart flexible main column, HUD approximately 240–260px, order/settings approximately 280–310px in wide layouts. At narrower desktop widths combine HUD and order in one side column when necessary. Never reduce chart below usable width. Chart height target ≥340px at 1366×768 where practical; avoid unnecessary top/bottom waste. Position area under chart, immediate close visible with open position; clear empty state otherwise. Order settings visible inline; no need to hunt for the settings icon.
- 48px primary action height and full-width aligned buttons. Use existing `롱 진입`, `숏 진입`, `관망`, `즉시 청산`. The actual app must not replace these with prototype preview actions.

### Unfolded portrait 600–850px
- Compact header, horizontal scrollable symbols, readable full-width chart (~280–340px target), HUD and trade configuration side by side. Allow vertical scroll. Four-item Arena bottom navigation and no global sidebar. Keep immediate close reachable (sticky action controls or clearly persistent position action); do not let bars overlap content.

### Folded 360–500px
- Condensed header and account band; symbol strip; chart target ≥240px in both 390×616 and 360×568 (vertical scrolling permitted). Do not shrink chart to 93px to fit all panels. Use clear compact collapsed details/settings sheet. Trading actions and bottom nav reachable with touch; 44px minimum touch targets, respect safe-area insets, reserve bottom padding. Hidden duplicates must not remain keyboard-focusable. No document-level horizontal scroll; watchlist only may scroll horizontally. Position close must remain reachable during overlays. Use one primary action cluster per viewport.
- Reference 390×844 and 360×568 screenshots are viewport captures, not a requirement to fit every detail above the fold. Use the HTML to scroll and inspect.

## 5. Motion and interactions

Use existing effect engine and settings. One event cue per actual event; no duplicate effects on re-render/reload; immediate close remains actionable. Easing cubic-bezier(.2,.8,.2,1). Button press 100–150ms; hover 120–180ms; panels 180–260ms; tab transitions 220–320ms; trading state cue 300–700ms. Use opacity/transform where possible. No animated height/width on tick updates. Never move the order target as the user presses it. Price changes highlight subtly, avoid motion on every tick. Off disables nonessential effects; other levels map to existing semantics, do not silently rename/change stored values. Respect prefers-reduced-motion, sound/haptic toggles and existing behavior. No rewards for volume, leverage or losses. The prototype only demonstrates visual state transitions, not the full four-level audio/haptic implementation.

## 6. Functional mapping and non-negotiable boundaries

- Trading view uses existing marketHub, sessionEngine, judgment and Lightweight Charts. Current thresholds and feature weighting unchanged; `validated=false`, `RESEARCH_STATUS=STOPPED`. Directional score distinct from permission to execute; actual disabled reasons from engine. Investigate skip disabled condition but do not alter it without approval. The sample ±0.45 thresholds are to be confirmed against source. Keep warning visible once, with detailed explanation expandable.
- Settings expose existing supported fields; defaults illustrated 100 USDT margin, 2×, 200 USDT notional, TP 1.5%, SL 1%, BE start .6%, trailing start .6%, gap .35%, fee .04% per side, percentages on margin return. These are examples from previous reports, verify actual code and current session settings. Starting balance expose only if existing behavior supports it safely; otherwise report. Preserve current records, settings and session continuity. No dummy save controls.
- Chart position levels reflect actual active engine values; remove levels on close. Never fabricate bid/ask, funding, price, or unsupported levels.
- Journal, review, analytics, preferences, session summary reuse existing data and logic, design empty states as well as populated states; preserve STEP 19 profit-factor and accounting corrections. Keep the execution lifecycle mounted while switching Arena views. No new trade engine.
- Existing Rextora routes and STEP 20-A shell fix preserved; return `/dashboard`. No global CSS changes, database migration, paid calls, real/testnet orders, strategy research, deployment, reset/clean/commit/push. Physical Fold8 checks are owner's separate acceptance.

## 7. Visual and functional acceptance

Compare reference and actual screenshots at 1920×1080, 1536×864, 1366×768, 720×900, 600×800, 480×758, 412×651, 390×616, 360×568. Check empty/open/protected positions, all tabs, settings and session summary. Measure chart height, header height, overflow, touch targets, console errors, real update responsiveness and duplicate subscriptions. Inspect screenshots manually; do not equate passing tests with design approval. Record short clips of transitions and existing effect levels. Use isolated fixtures for virtual actions and real public data for connection checks; no fixtures in owner runtime. Test automatic protection while another Arena view is visible and main Rextora navigation both ways. Typecheck, relevant tests and build; report actual outcomes and any differences from reference. Leave normal MacBook dev server available for owner review. No deployment until owner approval.
