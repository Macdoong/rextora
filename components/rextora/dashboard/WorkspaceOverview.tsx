"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";
import { useMarketSelection } from "../shell/MarketSelection";
import { useSharedAgentSession } from "../agent/AgentSessionProvider";
import { requestOpenAssistant } from "../agent/agentPersistence";
import type { CandlePoint } from "@/src/lib/rextora/charts/types";
import {
  buildFallbackInstrumentMeta,
  normalizeCanonicalSymbol,
  type ExchangeInstrument,
} from "@/src/lib/rextora/market/instrumentMetadata";
import { formatInstrumentPrice } from "@/src/lib/rextora/market/liveCandleUpdater";
import { historyStatusLabel, type useDashboardData } from "./dashboardData";
import { WorkspaceV3Chart } from "./WorkspaceV3Chart";
import { CryptoAssetIcon } from "./CryptoAssetIcon";
import { useWorkspaceLiveMarket } from "./useWorkspaceLiveMarket";
import {
  AI_CORE_STATUS_LABEL,
  AiCoreOrb,
  type AiCoreState,
  SummaryLibraryRing,
  SummaryLiveLock,
  SummaryPaperRail,
  SummarySearchSpectrum,
  SummaryValidationTrack,
} from "./WorkspaceV3Visuals";

const INTERVALS = ["1m", "5m", "15m", "1h"] as const;
const COMPAT_SHORT_BASES = new Set(["BTC", "ETH", "SOL", "BNB", "XRP"]);

function MarketWorkspace() {
  const { user } = useAuth();
  const scope = user?.userId ?? "";
  const {
    canonicalSymbol: selectedCanonical,
    select,
    interval,
    setIntervalName,
    restored: selectionRestored,
    hasSessionSelection,
  } = useMarketSelection();

  const {
    watchlistState,
    setWatchlistState,
    persistWatchlist,
    quotes,
    tickers24h,
    livePrices,
    streamStatus,
    liveEventCount,
    lastLiveAt,
    updating,
    refreshAll,
  } = useWorkspaceLiveMarket({
    scope,
    selectedCanonical,
    interval,
  });

  const [volume, showVolume] = useState(true);
  const [sourceOpen, setSourceOpen] = useState(false);

  // Watchlist management popover & row contextual menu state
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [replaceTarget, setReplaceTarget] = useState<string | null>(null);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogResults, setCatalogResults] = useState<ExchangeInstrument[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [rowMenuSymbol, setRowMenuSymbol] = useState<string | null>(null);
  const [draggedSymbol, setDraggedSymbol] = useState<string | null>(null);
  const [watchlistBusy, setWatchlistBusy] = useState(false);
  const syncedServerSelectionRef = useRef(false);

  const ranked = watchlistState.sortByChange;

  const getInstrumentMeta = (canonical: string): ExchangeInstrument =>
    watchlistState.instruments[canonical] ?? buildFallbackInstrumentMeta(canonical);

  // Count duplicate base assets (e.g. BTCUSDT + BTCUSDC) so display & <select> options distinguish quote assets
  const baseCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const sym of watchlistState.symbols) {
      const base = (
        watchlistState.instruments[sym] ?? buildFallbackInstrumentMeta(sym)
      ).baseAsset;
      counts.set(base, (counts.get(base) ?? 0) + 1);
    }
    return counts;
  }, [watchlistState.instruments, watchlistState.symbols]);

  const toSelectValue = (canonical: string): string => {
    const inst = getInstrumentMeta(canonical);
    if (
      inst.quoteAsset === "USDT" &&
      COMPAT_SHORT_BASES.has(inst.baseAsset) &&
      (baseCounts.get(inst.baseAsset) ?? 0) === 1
    ) {
      return inst.baseAsset;
    }
    return canonical;
  };

  // Restore server-saved selectedSymbol on fresh login / browser restart when sessionStorage has no tab selection
  useEffect(() => {
    if (
      syncedServerSelectionRef.current ||
      !selectionRestored ||
      !watchlistState.loaded
    ) {
      return;
    }
    syncedServerSelectionRef.current = true;
    if (!hasSessionSelection && watchlistState.selectedSymbol) {
      const savedCanonical = normalizeCanonicalSymbol(watchlistState.selectedSymbol);
      if (savedCanonical !== selectedCanonical) {
        select(toSelectValue(savedCanonical));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    hasSessionSelection,
    selectionRestored,
    watchlistState.loaded,
    watchlistState.selectedSymbol,
  ]);

  // Close row contextual menu on outside click / Escape
  useEffect(() => {
    if (!rowMenuSymbol && !catalogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setRowMenuSymbol(null);
        setCatalogOpen(false);
        setReplaceTarget(null);
      }
    };
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-watchlist-popover]")) return;
      if (target?.closest("[data-row-menu]")) return;
      setRowMenuSymbol(null);
      setCatalogOpen(false);
      setReplaceTarget(null);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDocClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDocClick);
    };
  }, [catalogOpen, rowMenuSymbol]);

  // Query authoritative Binance Futures catalog when popover opens or search query changes
  useEffect(() => {
    if (!catalogOpen) return;
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setCatalogLoading(true);
      setCatalogError(null);
      fetch(
        `/api/rextora/market/catalog?q=${encodeURIComponent(catalogQuery)}&limit=45`,
        { cache: "no-store", signal: controller.signal },
      )
        .then(async (res) => {
          const json = await res.json().catch(() => null);
          if (!res.ok) {
            throw new Error(json?.error ?? "종목 목록을 불러오지 못했습니다.");
          }
          return json;
        })
        .then((json) => {
          if (!active) return;
          setCatalogResults(json?.data?.instruments ?? []);
          setCatalogLoading(false);
        })
        .catch((err) => {
          if (!active || controller.signal.aborted) return;
          setCatalogError(
            err instanceof Error ? err.message : "종목 목록을 불러오지 못했습니다.",
          );
          setCatalogLoading(false);
        });
    }, 140);

    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [catalogOpen, catalogQuery]);

  const handleSelectInstrument = (rawOrCanonical: string) => {
    const canonical = normalizeCanonicalSymbol(rawOrCanonical);
    select(toSelectValue(canonical));
    setWatchlistState((prev) => ({ ...prev, selectedSymbol: canonical }));
    void persistWatchlist({ selectedSymbol: canonical });
  };

  const handleToggleSort = () => {
    const nextSort = !ranked;
    setWatchlistState((prev) => ({ ...prev, sortByChange: nextSort }));
    void persistWatchlist({ sortByChange: nextSort });
  };

  const handleAddOrReplaceSymbol = async (inst: ExchangeInstrument) => {
    if (watchlistBusy) return;
    setWatchlistBusy(true);
    let nextSymbols = [...watchlistState.symbols];
    let nextSelected = selectedCanonical;

    if (replaceTarget) {
      if (nextSymbols.includes(inst.symbol) && inst.symbol !== replaceTarget) {
        nextSymbols = nextSymbols.filter((s) => s !== replaceTarget);
      } else {
        nextSymbols = nextSymbols.map((s) => (s === replaceTarget ? inst.symbol : s));
      }
      if (selectedCanonical === replaceTarget) nextSelected = inst.symbol;
    } else if (!nextSymbols.includes(inst.symbol)) {
      nextSymbols = [...nextSymbols, inst.symbol];
    }

    setWatchlistState((prev) => ({
      ...prev,
      symbols: nextSymbols,
      selectedSymbol: nextSelected,
      instruments: { ...prev.instruments, [inst.symbol]: inst },
    }));
    const currentReplace = replaceTarget;
    setCatalogOpen(false);
    setReplaceTarget(null);
    setCatalogQuery("");

    const ok = await persistWatchlist({
      symbols: nextSymbols,
      selectedSymbol: nextSelected,
    });
    if (ok && currentReplace && selectedCanonical === currentReplace) {
      select(toSelectValue(inst.symbol));
    }
    setWatchlistBusy(false);
  };

  const handleRemoveSymbol = async (targetSymbol: string) => {
    if (watchlistState.symbols.length <= 1 || watchlistBusy) return;
    setWatchlistBusy(true);
    setRowMenuSymbol(null);
    const nextSymbols = watchlistState.symbols.filter((s) => s !== targetSymbol);
    const nextSelected =
      selectedCanonical === targetSymbol ? nextSymbols[0]! : selectedCanonical;

    setWatchlistState((prev) => ({
      ...prev,
      symbols: nextSymbols,
      selectedSymbol: nextSelected,
    }));
    if (selectedCanonical === targetSymbol) {
      select(toSelectValue(nextSelected));
    }
    await persistWatchlist({ symbols: nextSymbols, selectedSymbol: nextSelected });
    setWatchlistBusy(false);
  };

  const handleReorderSymbols = async (fromSymbol: string, toSymbol: string) => {
    if (fromSymbol === toSymbol || watchlistBusy) return;
    const list = [...watchlistState.symbols];
    const fromIdx = list.indexOf(fromSymbol);
    const toIdx = list.indexOf(toSymbol);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved!);

    setWatchlistState((prev) => ({
      ...prev,
      symbols: list,
      sortByChange: false,
    }));
    setRowMenuSymbol(null);
    await persistWatchlist({ symbols: list, sortByChange: false });
  };

  const selectedSnapshot = quotes[`${selectedCanonical}|${interval}`];
  const series = selectedSnapshot?.points;
  const activeInstrument = getInstrumentMeta(selectedCanonical);

  // Genuine 24h price change % computed against authoritative 24h open price
  const computeLive24hChangePct = (
    sym: string,
    rows?: CandlePoint[] | null,
  ): number | null => {
    const ticker = tickers24h[sym];
    const live = livePrices[sym]?.price ?? rows?.at(-1)?.close ?? null;
    if (ticker) {
      const open24h = ticker.lastPrice - ticker.priceChange;
      if (live != null && Number.isFinite(open24h) && open24h > 0) {
        return ((live - open24h) / open24h) * 100;
      }
      return ticker.priceChangePercent;
    }
    return null;
  };

  const getDisplayPrice = (sym: string, rows?: CandlePoint[] | null): number | null =>
    livePrices[sym]?.price ?? rows?.at(-1)?.close ?? tickers24h[sym]?.lastPrice ?? null;

  const selected24hChange = computeLive24hChangePct(selectedCanonical, series);
  const lastPrice = getDisplayPrice(selectedCanonical, series);
  const hi120 = series?.length ? Math.max(...series.map((c) => c.high)) : null;
  const lo120 = series?.length ? Math.min(...series.map((c) => c.low)) : null;
  const posPct =
    lastPrice != null && hi120 != null && lo120 != null && hi120 > lo120
      ? Math.max(4, Math.min(96, ((lastPrice - lo120) / (hi120 - lo120)) * 100))
      : 50;

  const orderedWatch = useMemo(() => {
    const list = [...watchlistState.symbols];
    if (!ranked) return list;
    return list.sort((a, b) => {
      const ca = Math.abs(computeLive24hChangePct(a, quotes[`${a}|${interval}`]?.points) ?? -1);
      const cb = Math.abs(computeLive24hChangePct(b, quotes[`${b}|${interval}`]?.points) ?? -1);
      return cb - ca;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interval, livePrices, quotes, ranked, tickers24h, watchlistState.symbols]);

  const selectSymbols = useMemo(() => {
    const all = [...watchlistState.symbols];
    if (selectedCanonical && !all.includes(selectedCanonical)) {
      all.unshift(selectedCanonical);
    }
    return all;
  }, [selectedCanonical, watchlistState.symbols]);

  const effectiveTimestamp = lastLiveAt ?? selectedSnapshot?.fetchedAt ?? null;
  const stamp = effectiveTimestamp
    ? new Date(effectiveTimestamp).toLocaleTimeString("ko-KR")
    : "—";

  const streamDotClass =
    series === null || streamStatus === "error"
      ? " is-bad"
      : selectedSnapshot?.stale ||
          streamStatus === "reconnecting" ||
          streamStatus === "stale" ||
          updating
        ? " is-warn"
        : "";

  const streamLabel = (() => {
    if (series === null) return "거래소 시세 확인 불가 · 재시도 필요";
    if (streamStatus === "live" && liveEventCount > 0) {
      return `실시간 연결됨 · Binance USDⓈ-M · ${stamp}`;
    }
    if (streamStatus === "reconnecting") {
      return `시세 스트림 재연결 중 · 최근 ${stamp}`;
    }
    if (streamStatus === "stale") {
      return `시세 지연 감지 · 최근 ${stamp}`;
    }
    if (selectedSnapshot?.stale || updating) {
      return `캐시 시세${stamp !== "—" ? ` · 기준 ${stamp}` : ""} · 최신 확인 중`;
    }
    return `캐시 조회 · 기준 ${stamp} · 실시간 연결 대기`;
  })();

  const hasMultiQuoteCollision = (sym: string) => {
    const base = getInstrumentMeta(sym).baseAsset;
    return (baseCounts.get(base) ?? 0) > 1;
  };

  return (
    <section
      className="studio-grid ws-v3-terminal"
      aria-label="시장 터미널"
      data-live-events={liveEventCount}
      data-stream-status={streamStatus}
    >
      {/* Left: Exact V3 Borderless Market Chart */}
      <div className="ws-v3-chart-surface">
        <div className="ws-v3-chart-top">
          <div className="ws-v3-price-hero">
            <div className="ws-v3-pair-caption">
              <CryptoAssetIcon
                symbol={activeInstrument.symbol}
                baseAsset={activeInstrument.baseAsset}
                quoteAsset={activeInstrument.quoteAsset}
                marketType={activeInstrument.marketType}
                size={22}
              />
              <span>
                {activeInstrument.baseAsset} / {activeInstrument.quoteAsset}
              </span>
              <span aria-hidden="true">·</span>
              <span>{activeInstrument.displayName}</span>
              <span className="ws-v3-market-kind">{activeInstrument.marketLabel}</span>
              {!activeInstrument.available ? (
                <span className="ws-v3-delisted-tag">거래 중지 · {activeInstrument.status}</span>
              ) : null}
            </div>
            <div className="ws-v3-price-main-row">
              <strong className="ws-v3-price-big tnum" data-testid="workspace-current-price">
                {lastPrice != null
                  ? formatInstrumentPrice(lastPrice, {
                      pricePrecision: activeInstrument.pricePrecision,
                      tickSize: activeInstrument.tickSize,
                    })
                  : "—"}
              </strong>
              {selected24hChange != null ? (
                <span
                  className={`ws-v3-price-delta tnum ${selected24hChange < 0 ? "is-down-txt" : "is-up-txt"}`}
                >
                  {selected24hChange >= 0 ? "+" : ""}
                  {selected24hChange.toFixed(2)}% (24시간)
                </span>
              ) : null}
            </div>
          </div>

          <div className="ws-v3-chart-controls">
            <select
              className="ws-v3-symbol-sel"
              aria-label="종목"
              value={toSelectValue(selectedCanonical)}
              onChange={(e) => handleSelectInstrument(e.target.value)}
            >
              {selectSymbols.map((sym) => {
                const inst = getInstrumentMeta(sym);
                const optVal = toSelectValue(sym);
                return (
                  <option key={sym} value={optVal}>
                    {hasMultiQuoteCollision(sym) || inst.quoteAsset !== "USDT"
                      ? `${inst.baseAsset}/${inst.quoteAsset}`
                      : inst.baseAsset}
                  </option>
                );
              })}
            </select>
            {/* Visually concealed select keeps getByLabel("봉 간격").selectOption() intact without duplicating the V3 pill rail */}
            <select
              className="ws-v3-sr-select"
              aria-label="봉 간격"
              tabIndex={-1}
              value={interval}
              onChange={(e) => setIntervalName(e.target.value)}
            >
              {INTERVALS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <div className="ws-v3-tf-rail" role="group" aria-label="봉 간격 빠른 선택">
              {INTERVALS.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  className={`ws-v3-tf-btn${interval === tf ? " is-active" : ""}`}
                  aria-pressed={interval === tf}
                  onClick={() => setIntervalName(tf)}
                >
                  {tf}
                </button>
              ))}
            </div>
            <div className="ws-v3-actions-row studio-actions">
              <button
                type="button"
                aria-pressed={volume}
                onClick={() => showVolume(!volume)}
              >
                거래량
              </button>
              <button
                type="button"
                className="ws-v3-refresh-ico"
                title="시세 새로고침"
                aria-label="시세 새로고침"
                aria-busy={updating}
                disabled={!scope || updating}
                onClick={refreshAll}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  className={updating ? "animate-spin" : undefined}
                >
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {series ? (
          <WorkspaceV3Chart
            key={`${selectedCanonical}|${interval}`}
            candles={series}
            symbol={activeInstrument.symbol}
            baseAsset={activeInstrument.baseAsset}
            quoteAsset={activeInstrument.quoteAsset}
            pricePrecision={activeInstrument.pricePrecision}
            tickSize={activeInstrument.tickSize}
            interval={interval}
            showVolume={volume}
          />
        ) : (
          <div className="ws-v3-chart-stage" data-testid="chart-shell">
            <div className="ws-v3-chart-overlay is-visible" role="status">
              <div style={{ color: "#d0d6e0" }}>
                {series === null
                  ? "거래소 시세를 확인할 수 없습니다. 연결을 확인한 뒤 새로고침하세요."
                  : "시장 데이터를 불러오는 중입니다."}
              </div>
              {series === null ? (
                <button
                  type="button"
                  className="ws-v3-btn ws-v3-btn-sm"
                  disabled={!scope || updating}
                  onClick={refreshAll}
                >
                  시세 다시 조회
                </button>
              ) : null}
            </div>
          </div>
        )}

        <div className="ws-v3-chart-foot">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span role="status" data-testid="workspace-live-status">
              <i className={`ws-v3-status-dot${streamDotClass}`} style={{ marginRight: 6 }} />
              {streamLabel}
            </span>
            <span className="ws-v3-prov-wrap">
              <button
                type="button"
                className="ws-v3-prov-trigger"
                aria-expanded={sourceOpen}
                onClick={() => setSourceOpen((v) => !v)}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 16v-4M12 8h.01" />
                </svg>
                <span>
                  {series === null || streamStatus === "error"
                    ? "시세 확인 불가"
                    : streamStatus === "live" && liveEventCount > 0
                      ? "실시간 거래소 피드"
                      : streamStatus === "reconnecting"
                        ? "시세 재연결 중"
                        : streamStatus === "stale" || selectedSnapshot?.stale
                          ? "캐시 · 시세 지연"
                          : "조회 캐시 · 실시간 대기"}
                </span>
              </button>
              {sourceOpen ? (
                <div className="ws-v3-popover-panel" role="region" aria-label="시세 출처 안내">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 8,
                      paddingBottom: 6,
                      borderBottom: "1px solid rgba(255,255,255,0.08)",
                    }}
                  >
                    <strong style={{ fontSize: 13.5 }}>시세 및 데이터 출처</strong>
                    <button
                      type="button"
                      className="ws-v3-inline-link"
                      onClick={() => setSourceOpen(false)}
                    >
                      닫기
                    </button>
                  </div>
                  <p style={{ margin: 0, fontSize: 13, color: "#d0d6e0" }}>
                    Binance USDⓈ-M 무기한 선물(fapi/fstream) 공유 소켓에서 실시간 체결·1분봉을 수신하고 최근 120개 OHLCV 봉과 결합합니다. 가짜 시세를 생성하지 않으며 재연결 시 누락 봉을 복구합니다.
                  </p>
                </div>
              ) : null}
            </span>
          </span>
          {hi120 != null && lo120 != null ? (
            <span className="tnum">
              {series?.length ?? 120}봉 범위{" "}
              {formatInstrumentPrice(lo120, {
                pricePrecision: activeInstrument.pricePrecision,
                tickSize: activeInstrument.tickSize,
              })}{" "}
              –{" "}
              {formatInstrumentPrice(hi120, {
                pricePrecision: activeInstrument.pricePrecision,
                tickSize: activeInstrument.tickSize,
              })}
            </span>
          ) : null}
        </div>
      </div>

      {/* Right: Dynamic V3 Watchlist + Search/Manage Controls + 120-Bar Context */}
      <aside className="ws-v3-right-col" aria-label="관심 시장">
        <div className="ws-v3-section-head ws-v3-watch-header">
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <h2>관심 시장</h2>
            <span className="tnum ws-v3-watch-count" style={{ fontSize: 13, color: "#a0a9b8" }}>
              {watchlistState.symbols.length}
            </span>
          </div>
          <div className="ws-v3-watch-tools" data-watchlist-popover="true">
            <button
              type="button"
              className="ws-v3-inline-link is-brand ws-v3-watch-add-btn"
              aria-expanded={catalogOpen}
              data-testid="watchlist-add-button"
              onClick={() => {
                setReplaceTarget(null);
                setCatalogOpen((v) => !v);
                setRowMenuSymbol(null);
              }}
            >
              <span>+ 종목</span>
            </button>
            <button
              type="button"
              className="ws-v3-inline-link"
              aria-pressed={ranked}
              onClick={handleToggleSort}
            >
              <span>{ranked ? "변동률 높은순" : "24h 변동률순"}</span>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="m7 15 5 5 5-5M7 9l5-5 5 5" />
              </svg>
            </button>

            {catalogOpen ? (
              <div
                className="ws-v3-catalog-popover"
                role="dialog"
                aria-label={replaceTarget ? "종목 교체" : "관심 종목 추가"}
                data-testid="watchlist-catalog-popover"
              >
                <div className="ws-v3-catalog-head">
                  <strong>
                    {replaceTarget ? `종목 교체 (${replaceTarget})` : "거래소 선물 종목 추가"}
                  </strong>
                  <button
                    type="button"
                    className="ws-v3-inline-link"
                    onClick={() => {
                      setCatalogOpen(false);
                      setReplaceTarget(null);
                    }}
                  >
                    닫기
                  </button>
                </div>
                <input
                  type="search"
                  className="ws-v3-catalog-search"
                  placeholder="종목/자산 검색 (예: LINK, AVAX, USDC)"
                  aria-label="거래소 종목 검색"
                  autoFocus
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                />
                <div className="ws-v3-catalog-list" role="listbox" aria-label="검색된 종목">
                  {catalogLoading ? (
                    <div className="ws-v3-catalog-state">거래소 카탈로그 조회 중…</div>
                  ) : catalogError ? (
                    <div className="ws-v3-catalog-state is-error">{catalogError}</div>
                  ) : catalogResults.length === 0 ? (
                    <div className="ws-v3-catalog-state">일치하는 무기한 선물 종목이 없습니다.</div>
                  ) : (
                    catalogResults.map((inst) => {
                      const alreadyAdded =
                        watchlistState.symbols.includes(inst.symbol) &&
                        inst.symbol !== replaceTarget;
                      return (
                        <button
                          key={inst.symbol}
                          type="button"
                          className="ws-v3-catalog-item"
                          disabled={alreadyAdded || watchlistBusy}
                          onClick={() => void handleAddOrReplaceSymbol(inst)}
                        >
                          <CryptoAssetIcon
                            symbol={inst.symbol}
                            baseAsset={inst.baseAsset}
                            quoteAsset={inst.quoteAsset}
                            marketType={inst.marketType}
                            size={20}
                          />
                          <span className="ws-v3-catalog-item-meta">
                            <span className="ws-v3-catalog-sym">{inst.symbol}</span>
                            <span className="ws-v3-catalog-sub">
                              {inst.displayName} · {inst.marketLabel}
                            </span>
                          </span>
                          <span className="ws-v3-catalog-action">
                            {alreadyAdded ? "추가됨" : replaceTarget ? "교체" : "추가"}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="ws-v3-watch-table" data-testid="watchlist-rows">
          {orderedWatch.map((sym, idx) => {
            const inst = getInstrumentMeta(sym);
            const quote = quotes[`${sym}|${interval}`];
            const rows = quote?.points;
            const rowPrice = getDisplayPrice(sym, rows);
            const change24h = computeLive24hChangePct(sym, rows);

            const values = rows?.slice(-26).map((r) => r.close) ?? [];
            const bottom = values.length ? Math.min(...values) : 0;
            const top = values.length ? Math.max(...values) : 1;
            const range = top - bottom || 1;
            const coords = values.map((v, i) => [
              Number(((i * 64) / Math.max(1, values.length - 1)).toFixed(1)),
              Number((21 - (18 * (v - bottom)) / range).toFixed(1)),
            ]);
            const strokeColor =
              change24h == null ? "#a0a9b8" : change24h >= 0 ? "#1cd898" : "#eb6674";
            const lastPt = coords.at(-1);
            const menuOpen = rowMenuSymbol === sym;
            const labelSym =
              hasMultiQuoteCollision(sym) || inst.quoteAsset !== "USDT"
                ? `${inst.baseAsset}/${inst.quoteAsset}`
                : inst.baseAsset;

            return (
              <div
                key={sym}
                className={`ws-v3-watch-row-wrap${draggedSymbol === sym ? " is-dragging" : ""}`}
                draggable={!ranked}
                onDragStart={() => setDraggedSymbol(sym)}
                onDragEnd={() => setDraggedSymbol(null)}
                onDragOver={(e) => {
                  if (!ranked && draggedSymbol && draggedSymbol !== sym) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!ranked && draggedSymbol && draggedSymbol !== sym) {
                    void handleReorderSymbols(draggedSymbol, sym);
                  }
                  setDraggedSymbol(null);
                }}
              >
                <button
                  type="button"
                  className="studio-quote"
                  data-symbol={sym}
                  aria-pressed={selectedCanonical === sym}
                  onClick={() => handleSelectInstrument(sym)}
                >
                  {/* Column 1: Dynamic 20px asset icon */}
                  <CryptoAssetIcon
                    symbol={inst.symbol}
                    baseAsset={inst.baseAsset}
                    quoteAsset={inst.quoteAsset}
                    marketType={inst.marketType}
                    size={20}
                  />

                  {/* Column 2: Symbol + asset name + quote/status */}
                  <div className="ws-v3-watch-id">
                    <span className="ws-v3-watch-sym">{labelSym}</span>
                    <span className="ws-v3-watch-name" title={inst.symbol}>
                      {!inst.available
                        ? `${inst.displayName} · 중지`
                        : inst.displayName}
                    </span>
                  </div>

                  {/* Column 3: Fixed 64x24 Sparkline */}
                  <svg className="ws-v3-watch-spark" viewBox="0 0 64 24" aria-hidden="true">
                    {coords.length > 1 ? (
                      <>
                        <polyline
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points={coords.map((p) => p.join(",")).join(" ")}
                        />
                        {lastPt ? (
                          <circle cx={lastPt[0]} cy={lastPt[1]} r="2.2" fill={strokeColor} />
                        ) : null}
                      </>
                    ) : (
                      <line
                        x1="0"
                        y1="12"
                        x2="64"
                        y2="12"
                        stroke="rgba(255,255,255,0.18)"
                        strokeWidth="1.2"
                        strokeDasharray="3 3"
                      />
                    )}
                  </svg>

                  {/* Column 4: Right-aligned tabular current price & 24h % change */}
                  <div className="ws-v3-watch-nums tnum">
                    <span className="ws-v3-watch-price">
                      {rowPrice != null
                        ? formatInstrumentPrice(rowPrice, {
                            pricePrecision: inst.pricePrecision,
                            tickSize: inst.tickSize,
                          })
                        : quote?.points === null
                          ? "미확인"
                          : "…"}
                    </span>
                    <strong
                      className={`ws-v3-watch-chg ${
                        change24h == null ? "" : change24h >= 0 ? "is-up-txt" : "is-down-txt"
                      }`}
                      title="24시간 등락률"
                    >
                      {change24h == null
                        ? "—"
                        : `${change24h >= 0 ? "+" : ""}${change24h.toFixed(2)}%`}
                    </strong>
                  </div>
                </button>

                <div className="ws-v3-watch-menu-wrap" data-row-menu="true">
                  <button
                    type="button"
                    className="ws-v3-watch-more"
                    aria-label={`${inst.symbol} 관리 메뉴`}
                    aria-expanded={menuOpen}
                    onClick={() => {
                      setRowMenuSymbol(menuOpen ? null : sym);
                      setCatalogOpen(false);
                    }}
                  >
                    ⋯
                  </button>
                  {menuOpen ? (
                    <div className="ws-v3-row-menu" role="menu" aria-label={`${inst.symbol} 작업`}>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setReplaceTarget(sym);
                          setCatalogOpen(true);
                          setRowMenuSymbol(null);
                        }}
                      >
                        종목 교체
                      </button>
                      {!ranked && idx > 0 ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() =>
                            void handleReorderSymbols(sym, orderedWatch[idx - 1]!)
                          }
                        >
                          위로 이동
                        </button>
                      ) : null}
                      {!ranked && idx < orderedWatch.length - 1 ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() =>
                            void handleReorderSymbols(sym, orderedWatch[idx + 1]!)
                          }
                        >
                          아래로 이동
                        </button>
                      ) : null}
                      <button
                        type="button"
                        role="menuitem"
                        className="is-danger"
                        disabled={watchlistState.symbols.length <= 1}
                        onClick={() => void handleRemoveSymbol(sym)}
                      >
                        목록에서 제거
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {orderedWatch.some((ticker) => quotes[`${ticker}|${interval}`]?.stale) ? (
          <small role="status" style={{ color: "#e9b456", fontSize: 13 }}>
            {updating
              ? "일부 이전 시세 표시 중 · 최신 확인 중"
              : "일부 최신 시세를 확인하지 못해 이전 값을 표시합니다."}
          </small>
        ) : null}

        <div className="ws-v3-insight-block">
          <div className="ws-v3-section-head">
            <Link href="/ai-desk" className="ws-v3-inline-link is-brand">
              AI Desk 시장 검토 →
            </Link>
            <span className="tnum" style={{ fontSize: 13, color: "#a0a9b8" }}>
              {series?.length ?? 120}봉
            </span>
          </div>
          <div style={{ fontSize: 15, fontWeight: 600, color: "#f1f3f7" }}>
            {activeInstrument.baseAsset}/{activeInstrument.quoteAsset} · {interval} 시장 검토
          </div>
          <p style={{ margin: 0, fontSize: 13.5, color: "#d0d6e0" }}>
            {series && hi120 != null && lo120 != null
              ? `${selectedSnapshot?.stale || updating ? "이전 조회 기준 · " : ""}현재가는 최근 ${series.length}개 봉 범위의 ${Math.round(posPct)}% 위치입니다.`
              : "거래소 시세 확인 전에는 범위를 표시하지 않습니다."}
          </p>
          {series && hi120 != null && lo120 != null ? (
            <div>
              <div className="ws-v3-range-rail">
                <div className="ws-v3-range-fill" style={{ width: `${posPct.toFixed(1)}%` }} />
                <i className="ws-v3-range-pin" style={{ left: `${posPct.toFixed(1)}%` }} />
              </div>
              <div
                className="tnum"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 13,
                  color: "#b0b9c7",
                }}
              >
                <span>
                  저{" "}
                  {formatInstrumentPrice(lo120, {
                    pricePrecision: activeInstrument.pricePrecision,
                    tickSize: activeInstrument.tickSize,
                  })}
                </span>
                <span>
                  고{" "}
                  {formatInstrumentPrice(hi120, {
                    pricePrecision: activeInstrument.pricePrecision,
                    tickSize: activeInstrument.tickSize,
                  })}
                </span>
              </div>
            </div>
          ) : null}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              paddingTop: 4,
            }}
          >
            <button
              type="button"
              className="ws-v3-inline-link is-brand"
              onClick={() =>
                requestOpenAssistant({
                  query: `${selectedCanonical} ${interval} 시장 구조와 변동폭 대비 전략 가설을 검토해 줘`,
                })
              }
            >
              AI 가설 요청
            </button>
            <Link href="/cost-analysis" className="ws-v3-inline-link">
              비용 분석 →
            </Link>
          </div>
        </div>
      </aside>
    </section>
  );
}

function DeskPrompt({
  hasExecutingResearch,
}: {
  hasExecutingResearch: boolean;
}) {
  const session = useSharedAgentSession();
  const { canonicalSymbol, interval } = useMarketSelection();
  const [draft, setDraft] = useState("");

  const disabled =
    !session.sessionHydrated ||
    session.isThinking ||
    session.sessionRecoveryRequired ||
    session.sessionSwitchRecoveryRequired;

  let aiState: AiCoreState = "idle";
  if (
    session.sessionHydrationError ||
    session.sessionPersistenceError ||
    session.sessionRecoveryRequired ||
    session.sessionSwitchRecoveryRequired
  ) {
    aiState = "error";
  } else if (
    session.pendingProposedAction ||
    session.missionTimeline.pendingApprovals.length > 0
  ) {
    aiState = "approval";
  } else if (
    hasExecutingResearch ||
    (session.isThinking && session.turns.length > 0)
  ) {
    aiState = "processing";
  } else if (session.isThinking) {
    aiState = "analyzing";
  } else if (draft.trim().length > 0) {
    aiState = "listening";
  } else if (session.turns.length > 0) {
    aiState = "completed";
  }

  const submitDraft = () => {
    const query = draft.trim();
    if (!query || disabled) {
      if (!disabled) requestOpenAssistant();
      return;
    }
    requestOpenAssistant({ query });
    setDraft("");
  };

  return (
    <section className="ws-v3-ai-section" aria-label="AI 연구 명령">
      <div className="ws-v3-ai-bar" data-ai-state={aiState}>
        <AiCoreOrb state={aiState} />
        <input
          type="text"
          className="ws-v3-ai-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              submitDraft();
            }
          }}
          placeholder="검증하고 싶은 시장 가설이나 전략 비교 질문을 입력하세요"
          aria-label="AI 연구 질문 입력"
          disabled={disabled}
        />
        <div className="ws-v3-ai-meta-right">
          <span className="ws-v3-ai-state-subtle">
            {!session.sessionHydrated
              ? "대화 확인 중"
              : AI_CORE_STATUS_LABEL[aiState]}
          </span>
          <button
            type="button"
            className="ws-v3-btn ws-v3-btn-primary ws-v3-btn-sm"
            disabled={disabled}
            onClick={submitDraft}
          >
            질문 실행
          </button>
        </div>
      </div>

      <div className="ws-v3-ai-suggestions">
        <span className="ws-v3-ai-sug-label">추천 질문</span>
        <button
          type="button"
          className="ws-v3-ai-sug-btn"
          disabled={disabled}
          onClick={() =>
            requestOpenAssistant({
              query: `${canonicalSymbol} ${interval} 변동성 돌파 전략의 수수료·슬리피지 반영 성과를 비교해 줘`,
            })
          }
        >
          {canonicalSymbol} {interval} 돌파 전략 비교
        </button>
        <button
          type="button"
          className="ws-v3-ai-sug-btn"
          disabled={disabled}
          onClick={() =>
            requestOpenAssistant({
              query: "오늘 확인해야 할 연구와 다음 검증 단계를 정리해 줘",
            })
          }
        >
          오늘 해야 할 연구 확인
        </button>
        <button
          type="button"
          className="ws-v3-ai-sug-btn"
          disabled={disabled}
          onClick={() =>
            requestOpenAssistant({
              query: "현재 위험 한도 상태와 실전 차단 사유를 정리해 줘",
            })
          }
        >
          위험 한도 · 실전 차단 점검
        </button>
      </div>
    </section>
  );
}

export function WorkspaceOverview({
  data,
}: {
  data: ReturnType<typeof useDashboardData>;
}) {
  const pending = data.error ? "확인 불가" : "조회 중";
  const paperActive =
    data.paperSessionStatus === "active" ||
    data.paperSessionStatus === "진행 중";
  const liveAllowed = Boolean(data.status?.liveAllowed);
  const completedCount = data.jobs.filter((j) => j.status === "completed").length;

  return (
    <>
      <DeskPrompt hasExecutingResearch={Boolean(data.executingResearch)} />
      <MarketWorkspace />
      <nav
        className="studio-stats ws-v3-summary-strip"
        aria-label="워크스페이스 요약"
      >
        <Link href="/results?tab=library" className="ws-v3-metric-col">
          <div className="ws-v3-m-top">
            <div>
              <span className="ws-v3-m-label">전략 라이브러리</span>
              <strong className="ws-v3-m-val tnum">
                {data.strategyCount == null ? pending : `${data.strategyCount}개`}
              </strong>
            </div>
            <SummaryLibraryRing count={data.strategyCount} />
          </div>
          <span className="ws-v3-m-sub">
            {data.researchSnapshotStale ? "이전 확인값 · 갱신 중" : "보유 검증 전략"}
          </span>
        </Link>

        <Link href="/strategy-search" className="ws-v3-metric-col">
          <div className="ws-v3-m-top">
            <div>
              <span className="ws-v3-m-label">탐색 작업</span>
              <strong className="ws-v3-m-val">
                {data.executingResearch
                  ? historyStatusLabel(data.executingResearch.status)
                  : data.initialLoading
                    ? pending
                    : "대기"}
              </strong>
            </div>
            <SummarySearchSpectrum active={Boolean(data.executingResearch)} />
          </div>
          <span className="ws-v3-m-sub">
            {data.executingResearch?.uniqueEvaluatedCount != null
              ? `${data.executingResearch.uniqueEvaluatedCount}개 조합 평가`
              : "이어서 탐색"}
          </span>
        </Link>

        <Link href="/results" className="ws-v3-metric-col">
          <div className="ws-v3-m-top">
            <div>
              <span className="ws-v3-m-label">최근 연구 결과</span>
              <strong
                className="ws-v3-m-val"
                style={{ color: data.completedRecent ? "#1cd898" : undefined }}
              >
                {data.completedRecent
                  ? "완료"
                  : data.initialLoading
                    ? pending
                    : "—"}
              </strong>
            </div>
            <SummaryValidationTrack completed={Boolean(data.completedRecent)} />
          </div>
          <span className="ws-v3-m-sub">
            {completedCount > 0 ? `완료 기록 ${completedCount}건` : "Holdout · WF · 비용"}
          </span>
        </Link>

        <Link href="/paper-trading" className="ws-v3-metric-col">
          <div className="ws-v3-m-top">
            <div>
              <span className="ws-v3-m-label">모의매매</span>
              <strong className="ws-v3-m-val">
                {data.paperSessionStatus || (data.initialLoading ? pending : "대기")}
              </strong>
            </div>
            <SummaryPaperRail active={paperActive} />
          </div>
          <span className="ws-v3-m-sub">{data.paperName || "세션 보기"}</span>
        </Link>

        <Link href="/live-trading" className="ws-v3-metric-col">
          <div className="ws-v3-m-top">
            <div>
              <span className="ws-v3-m-label">실전 게이트</span>
              <strong
                className="ws-v3-m-val"
                style={{
                  color: !data.status
                    ? undefined
                    : liveAllowed
                      ? "#1cd898"
                      : "#eb6674",
                }}
              >
                {!data.status ? pending : liveAllowed ? "허용" : "차단"}
              </strong>
            </div>
            <SummaryLiveLock unlocked={liveAllowed} />
          </div>
          <span className="ws-v3-m-sub">
            {liveAllowed ? "실전 조건 확인" : "승인 대기 · 실주문 차단"}
          </span>
        </Link>
      </nav>
    </>
  );
}
