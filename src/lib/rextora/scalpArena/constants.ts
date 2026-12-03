/** Practice and live-paper arena limits. These do not change live risk engines. */

export const ARENA_STARTING_BALANCE = 10_000;
export const ARENA_DEFAULT_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
] as const;

/**
 * Public USDT-M weight budget at 8 symbols, refreshed no faster than 1.5s:
 * bookTicker 2×8 + depth(limit 10) 2×8 = 32 per refresh (~1,280/min).
 * Klines, premium index, and open interest are slower. The 2,400/min IP
 * budget leaves headroom, so the arena caps the watchlist at 8.
 */
export const ARENA_MAX_WATCH = 8;
export const ARENA_MIN_WATCH = 1;
export const ARENA_STALE_MS = 4_000;
export const ARENA_LIVE_REFRESH_MS = 1_500;

/** VIP0 account fee is not read. Signed reads are intentionally not used. */
export const ARENA_ASSUMED_TAKER_FEE = 0.0004;
export const ARENA_FEE_LABEL =
  "가정한 테이커 수수료 0.04%입니다. 계정 수수료는 조회하지 않았습니다.";

export const ARENA_DEFAULT_MARGIN = 100;
export const ARENA_DEFAULT_LEVERAGE = 2;
export const ARENA_DEFAULT_TP_RETURN_PCT = 1.5;
export const ARENA_DEFAULT_SL_RETURN_PCT = 1;
export const ARENA_DEFAULT_BREAKEVEN_PCT = 0.6;
/** 추적 손절은 기본적으로 이익이 이 비율에 닿은 뒤에만 손절선을 옮깁니다. 0이면 소폭 이익부터 즉시 추적합니다. */
export const ARENA_DEFAULT_TRAIL_ACTIVATION_PCT = 0.6;
export const ARENA_DEFAULT_MAX_HOLD_MS = 15 * 60 * 1000;
