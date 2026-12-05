"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { IChartApi, IPriceLine, ISeriesApi, Time, UTCTimestamp, WhitespaceData } from "lightweight-charts";
import type { CandleBar } from "@/src/lib/rextora/scalpArena/types";
import { ARENA_CHART_INTERVAL_LABELS, type ArenaChartInterval } from "@/src/lib/rextora/scalpArena/arenaCandleAggregation";
import { arenaChartDateTime, arenaChartTickTime, arenaClockTime, arenaIsoTime } from "./arenaDisplay";
import { animateArenaProgress } from "./arenaAnimationClock";
import { arenaChartPatch, arenaChartRows, arenaChartRowsWithBreaks, arenaEventDurationMs, arenaPlaceTradeMarkers, arenaSafePaneSize, arenaShouldFitWarmup, type ArenaChartEvent, type ArenaChartRow, type ArenaPlacedMarker, type ArenaTradeMarker, type ArenaChartSeriesRow } from "./arenaChartPresentation";
import { arenaOutOfRangeDirection } from "./arenaChartLevels";
import { ArenaCandlePane, arenaVisualAnchor, createArenaPositionBands, type ArenaCandleItem, type ArenaChartBand } from "./arenaChartMaterial";
import type { EffectLevel } from "./arenaEffects";

export interface ArenaChartLine {
  price: number;
  color: string;
  label: string;
}

export type ArenaChartMarker = ArenaTradeMarker;
export type ArenaOffscreenLevel = { label: string; direction: "up" | "down" };

export interface ArenaChartTheme {
  background: string;
  textColor: string;
  gridColor: string;
  borderColor: string;
  upColor: string;
  downColor: string;
  volumeUpColor: string;
  volumeDownColor: string;
  entryLongColor: string;
  entryShortColor: string;
  exitColor: string;
  fontFamily?: string;
}

export const ARENA_CHART_THEME_DEFAULT: ArenaChartTheme = {
  background: "#0B1320",
  textColor: "#A3ADC4",
  gridColor: "rgba(43, 53, 75, 0.9)",
  borderColor: "#2B354B",
  upColor: "#35D4AC",
  downColor: "#F47791",
  volumeUpColor: "rgba(53,212,172,0.45)",
  volumeDownColor: "rgba(244,119,145,0.45)",
  entryLongColor: "#10B981",
  entryShortColor: "#EF4444",
  exitColor: "#F59E0B",
};

const NO_MARKERS: ArenaChartMarker[] = [];

export function ArenaChart({
  symbol,
  candles,
  quoteUpdatedAt,
  lines,
  markers = NO_MARKERS,
  theme = ARENA_CHART_THEME_DEFAULT,
  band, event, claimEvent, motion = false, particles = false, numbers = false, pnl, executionIntensity, showResult = true,
  interval = 60_000, onOffscreenLevels, ambient,
}: {
  symbol: string;
  candles: CandleBar[];
  quoteUpdatedAt?: number | null;
  lines: ArenaChartLine[];
  markers?: ArenaChartMarker[];
  theme?: ArenaChartTheme;
  motion?: boolean;
  particles?: boolean;
  numbers?: boolean;
  executionIntensity?: "minimal" | "normal" | "rich" | "off";
  showResult?: boolean;
  ambient?: { sessionId: string; level: EffectLevel };
  band?: ArenaChartBand;
  event?: ArenaChartEvent;
  claimEvent?: (key: string) => boolean;
  pnl?: string;
  interval?: ArenaChartInterval;
  onOffscreenLevels?: (levels: ArenaOffscreenLevel[]) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Custom", Time, ArenaCandleItem | WhitespaceData<Time>> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const fitted = useRef("");
  const userScaled = useRef(false);
  const previousRows = useRef<{ symbol: string; rows: readonly ArenaChartRow[] }>({ symbol: "", rows: [] });
  const scaleRef = useRef(0);
  const material = useRef<ReturnType<typeof createArenaPositionBands> | null>(null);
  const priceLines = useRef(new Map<string, { api: IPriceLine; signature: string }>());
  const markerKey = useRef("");
  const nativeLast = useRef(true);
  const fx = useRef<HTMLDivElement | null>(null);
  const markerLayer = useRef<HTMLDivElement | null>(null);
  const glow = useRef<HTMLSpanElement | null>(null);
  const confirmed = useRef<HTMLSpanElement | null>(null);
  const burst = useRef<HTMLDivElement | null>(null);
  const burstEvent = useRef<ArenaChartEvent | null>(null);
  const reposition = useRef<(() => void) | null>(null);
  const cancelEventAnimation = useRef<() => void>(() => undefined);
  const offscreenLevelsRef = useRef(onOffscreenLevels);
  const offscreenSignatureRef = useRef("");
  const markerSignatureRef = useRef("");
  const markersRef = useRef(markers);
  const followFrom = useRef(0);
  const correction = useRef(false);
  const [ready, setReady] = useState(false);
  const [placedMarkers, setPlacedMarkers] = useState<ArenaPlacedMarker[]>([]);
  const intervalRef = useRef(interval);
  const previousInterval = useRef(interval);
  const seriesInterval = useRef(interval);
  const rows = useMemo(() => arenaChartRows(candles), [candles]);
  const latestCandle = rows.at(-1)?.[1];

  useEffect(() => { offscreenLevelsRef.current = onOffscreenLevels; }, [onOffscreenLevels]);
  useEffect(() => { markersRef.current = markers; reposition.current?.(); }, [markers]);

  useEffect(() => { intervalRef.current = interval; }, [interval]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const mountedLines = priceLines.current;
    let chart: IChartApi | null = null;
    let disposed = false;
    const markScaled = () => {
      userScaled.current = true;
    };
    host.addEventListener("pointerdown", markScaled);
    host.addEventListener("wheel", markScaled, { passive: true });
    void import("lightweight-charts").then((charts) => {
      if (disposed || !hostRef.current) return;
      chart = charts.createChart(hostRef.current, {
        autoSize: true,
        layout: {
          background: { type: charts.ColorType.VerticalGradient, topColor: "#121d2d", bottomColor: theme.background },
          textColor: theme.textColor,
          fontSize: 12,
          ...(theme.fontFamily ? { fontFamily: theme.fontFamily } : {}),
        },
        grid: {
          vertLines: { color: "rgba(111,137,172,.105)" },
          horzLines: { color: theme.gridColor, style: charts.LineStyle.SparseDotted },
        },
        rightPriceScale: { borderColor: theme.borderColor },
        timeScale: {
          borderColor: theme.borderColor,
          timeVisible: true,
          secondsVisible: intervalRef.current < 60_000,
          rightOffset: 1.25,
          lockVisibleTimeRangeOnResize: true,
          tickMarkFormatter: (time: Time) => arenaChartTickTime(time, intervalRef.current < 60_000),
        },
        localization: {
          locale: "ko-KR",
          dateFormat: "yyyy.MM.dd",
          timeFormatter: (time: Time) => arenaChartDateTime(time),
        },
        crosshair: { mode: charts.CrosshairMode.Normal, vertLine: { color: "#8494ad", labelBackgroundColor: "#27364e" }, horzLine: { color: "#8494ad", labelBackgroundColor: "#27364e" } },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
      });
      const candleSeries = chart.addCustomSeries(new ArenaCandlePane(charts.customSeriesDefaultOptions), {
        color: theme.upColor,
        lastValueVisible: true,
        priceLineVisible: true,
      });
      candleSeries.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.22 } });
      const volumeSeries = chart.addSeries(charts.HistogramSeries, {
        priceFormat: { type: "volume" },
        priceScaleId: "volume",
        lastValueVisible: false,
        priceLineVisible: false,
      });
      chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 }, visible: false });
      chartRef.current = chart;
      candleRef.current = candleSeries;
      volumeRef.current = volumeSeries;
      material.current = createArenaPositionBands(candleSeries);
      fitted.current = "";
      setReady(true);
    });
    return () => {
      disposed = true;
      host.removeEventListener("pointerdown", markScaled);
      host.removeEventListener("wheel", markScaled);
      chart?.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      material.current = null;
      mountedLines.clear();
      markerSignatureRef.current = "";
      offscreenSignatureRef.current = "";
      cancelEventAnimation.current();
      nativeLast.current = true;
      previousRows.current = { symbol: "", rows: [] };
      setReady(false);
    };
  }, [theme]);

  useEffect(() => {
    const chart = chartRef.current;
    const changed = previousInterval.current !== interval;
    previousInterval.current = interval;
    if (!chart) return;
    chart.timeScale().applyOptions({ secondsVisible: interval < 60_000 });
    if (interval < 60_000) chart.timeScale().applyOptions({ minBarSpacing: 4, rightOffset: 1.25 });
    if (changed && rows.length > 0 && !userScaled.current) chart.timeScale().fitContent();
  }, [interval, ready, rows.length]);

  useEffect(() => {
    const candleSeries = candleRef.current;
    const volumeSeries = volumeRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !volumeSeries || !chart) return;
    const before = previousRows.current;
    const swapped = before.symbol !== symbol;
    const patch = arenaChartPatch(swapped ? [] : before.rows, rows);
    const toCandle = (row: ArenaChartSeriesRow) => row.bar ? ({
      time: row.time as UTCTimestamp,
      open: row.bar.open,
      high: row.bar.high,
      low: row.bar.low,
      close: row.bar.close,
      color: row.bar.close >= row.bar.open ? theme.upColor : theme.downColor,
    }) : ({ time: row.time as UTCTimestamp });
    const toVolume = (row: ArenaChartSeriesRow) => row.bar ? ({
      time: row.time as UTCTimestamp,
      value: row.bar.volume,
      color: row.bar.close >= row.bar.open ? theme.volumeUpColor : theme.volumeDownColor,
    }) : ({ time: row.time as UTCTimestamp });
    const intervalChanged = seriesInterval.current !== interval;
    correction.current = patch.type === "replace" || intervalChanged;
    if (patch.type === "replace" || intervalChanged) {
      const seriesRows = arenaChartRowsWithBreaks(rows, interval);
      candleSeries.setData(seriesRows.map(toCandle));
      volumeSeries.setData(seriesRows.map(toVolume));
    } else {
      let previousTime = before.rows.at(-1)?.[0];
      for (const row of patch.rows) {
        if (previousTime != null && row[0] - previousTime > interval / 1000) {
          const emptyTime = (previousTime + interval / 1000) as UTCTimestamp;
          candleSeries.update({ time: emptyTime });
          volumeSeries.update({ time: emptyTime });
        }
        const seriesRow = { time: row[0], bar: row[1] };
        candleSeries.update(toCandle(seriesRow));
        volumeSeries.update(toVolume(seriesRow));
        previousTime = row[0];
      }
    }
    seriesInterval.current = interval;
    previousRows.current = { symbol, rows };
    if (swapped) userScaled.current = false;
    const last = rows.at(-1)?.[1].close ?? 0;
    const jumped = scaleRef.current > 0 && (last / scaleRef.current > 1.25 || last / scaleRef.current < 0.8);
    const warmupFit = arenaShouldFitWarmup(rows.length, userScaled.current);
    if (rows.length > 0 && (fitted.current !== symbol || (jumped && !userScaled.current) || warmupFit)) {
      chart.timeScale().fitContent();
      candleSeries.priceScale().applyOptions({ autoScale: true });
      fitted.current = symbol;
    }
    scaleRef.current = last;
    reposition.current?.();
  }, [rows, ready, symbol, theme, interval]);

  useEffect(() => {
    material.current?.(band, motion && !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    reposition.current?.();
  }, [rows, band, ready, motion]);

  useEffect(() => {
    const series = candleRef.current;
    if (!series) return;
    const finite = lines.filter((line) => Number.isFinite(line.price));
    const last = latestCandle?.close;
    const nearLast = last != null && finite.some((line) => Math.abs(line.price - last) / Math.max(Math.abs(last), 1e-9) < 0.0015);
    if (nativeLast.current !== !nearLast) series.applyOptions({ lastValueVisible: !nearLast, priceLineVisible: !nearLast });
    nativeLast.current = !nearLast;
    const rank = (label: string) => (/손절|추적/.test(label) ? 0 : /익절/.test(label) ? 1 : 2);
    const ordered = [...finite].sort((a, b) => rank(a.label) - rank(b.label));
    const shown: number[] = [];
    for (const line of ordered) {
      const clash = shown.some((price) => Math.abs(price - line.price) / Math.max(Math.abs(price), 1e-9) < 0.003);
      if (!clash) shown.push(line.price);
      const options = {
        price: line.price,
        color: line.color,
        lineWidth: 1 as const,
        lineStyle: 2 as const,
        axisLabelVisible: !clash,
        title: clash ? "" : line.label,
      };
      const signature = JSON.stringify(options);
      const previous = priceLines.current.get(line.label);
      if (previous?.signature === signature) continue;
      if (previous) previous.api.applyOptions(options);
      priceLines.current.set(line.label, { api: previous?.api ?? series.createPriceLine(options), signature });
    }
    for (const [label, old] of priceLines.current) {
      if (finite.some((line) => line.label === label)) continue;
      series.removePriceLine(old.api);
      priceLines.current.delete(label);
    }
    reposition.current?.();
  }, [lines, latestCandle?.close, ready]);

  useEffect(() => {
    const host = hostRef.current, overlay = fx.current, chart = chartRef.current, series = candleRef.current, dot = glow.current;
    if (!host || !overlay || !chart || !series || !dot) return;
    const timeScale = chart.timeScale();
    let frame = 0;
    const paint = () => {
      frame = 0;
      const pane = arenaSafePaneSize(() => chart.paneSize(), host.clientWidth, host.clientHeight);
      if (!pane) {
        dot.hidden = true;
        if (confirmed.current) confirmed.current.hidden = true;
        offscreenLevelsRef.current?.([]);
        if (markerSignatureRef.current) {
          markerSignatureRef.current = "";
          setPlacedMarkers([]);
        }
        return;
      }
      overlay.style.width = `${pane.width}px`;
      overlay.style.height = `${pane.height}px`;
      const activeBurst = burstEvent.current;
      if (activeBurst?.region && burst.current) {
        const levels = burst.current.querySelectorAll<HTMLElement>(".arena-burst-level");
        const coordinates = activeBurst.region.map((price) => series.priceToCoordinate(price));
        levels.forEach((level, index) => {
          const y = coordinates[index];
          level.hidden = y == null || y < 0 || y > pane.height;
          if (y != null) level.style.top = `${y}px`;
        });
        const visible = coordinates.filter((y) => y != null).map((y) => Math.max(0, Math.min(y, pane.height)));
        if (visible.length > 1) {
          burst.current.style.setProperty("--burst-region-top", `${Math.min(...visible)}px`);
          burst.current.style.setProperty("--burst-region-height", `${Math.max(...visible) - Math.min(...visible)}px`);
        }
      }
      const current = previousRows.current.rows.at(-1);
      const x = current ? timeScale.timeToCoordinate(current[0] as UTCTimestamp) : null;
      const y = current ? series.priceToCoordinate(current[1].close) : null;
      dot.hidden = x == null || y == null || x < 0 || x >= pane.width || y < 0 || y > pane.height;
      if (x != null && y != null) {
        dot.style.left = `${x}px`;
        dot.style.top = `${y}px`;
      }
      const outOfRange: ArenaOffscreenLevel[] = [];
      for (const [label, line] of priceLines.current) {
        const direction = arenaOutOfRangeDirection(series.priceToCoordinate(line.api.options().price), pane.height);
        if (direction) outOfRange.push({ label, direction });
      }
      outOfRange.sort((a, b) => a.label.localeCompare(b.label));
      const outOfRangeSignature = JSON.stringify(outOfRange);
      if (outOfRangeSignature !== offscreenSignatureRef.current) {
        offscreenSignatureRef.current = outOfRangeSignature;
        offscreenLevelsRef.current?.(outOfRange);
      }
      const cue = confirmed.current;
      if (cue?.dataset.event) {
        const ax = timeScale.timeToCoordinate(Number(cue.dataset.time) as UTCTimestamp);
        const ay = series.priceToCoordinate(Number(cue.dataset.price));
        if (ax == null || ay == null || ax < 0 || ax >= pane.width || ay < 0 || ay > pane.height) cue.hidden = true;
        else {
          cue.hidden = false;
          cue.style.left = `${ax}px`;
          cue.style.top = `${ay}px`;
          const line = cue.querySelector<HTMLElement>(".arena-event-line");
          if (line) { line.style.left = `${-ax}px`; line.style.width = `${pane.width}px`; }
        }
      }
      const markerPoints: Array<{ key: string; x: number; y: number; time: number; price: number; kind: ArenaTradeMarker["kind"]; label: string; realizedNetPnl?: number }> = [];
      const sourceRows = previousRows.current.rows;
      for (const marker of markersRef.current) {
        const anchor = arenaVisualAnchor(sourceRows, marker, intervalRef.current);
        if (anchor == null) continue;
        const mx = timeScale.timeToCoordinate(anchor);
        const my = series.priceToCoordinate(marker.price);
        if (mx == null || my == null || mx < -10 || mx > pane.width + 10 || my < -10 || my > pane.height + 10) continue;
        markerPoints.push({ key: marker.key, x: mx, y: my, time: marker.time, price: marker.price, kind: marker.kind, label: marker.label, realizedNetPnl: marker.realizedNetPnl });
      }
      const size = Math.round(Math.max(10, Math.min(16, pane.width < 440 ? 12 : 16, timeScale.options().barSpacing * .55 + 9)));
      markerLayer.current?.style.setProperty("--arena-marker-size", `${size}px`);
      const nextMarkers = arenaPlaceTradeMarkers(markerPoints, size + 2, pane.height);
      const markerSignature = JSON.stringify(nextMarkers);
      if (markerSignature !== markerSignatureRef.current) {
        markerSignatureRef.current = markerSignature;
        setPlacedMarkers(nextMarkers);
      }
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const observer = new ResizeObserver(queue);
    observer.observe(host);
    timeScale.subscribeVisibleLogicalRangeChange(queue);
    const drag = (e: PointerEvent) => { if (e.buttons || e.pointerType === "touch") queue(); };
    host.addEventListener("pointermove", drag, { passive: true });
    host.addEventListener("wheel", queue, { passive: true });
    reposition.current = queue;
    queue();
    return () => {
      observer.disconnect();
      timeScale.unsubscribeVisibleLogicalRangeChange(queue);
      host.removeEventListener("pointermove", drag);
      host.removeEventListener("wheel", queue);
      reposition.current = null;
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ready]);

  useEffect(() => {
    const previous = followFrom.current;
    followFrom.current = latestCandle?.close ?? 0;
    if (!numbers || correction.current || !previous || previous === latestCandle?.close || !latestCandle) return;
    const dot = glow.current;
    if (!dot || dot.hidden) return;
    const bps = Math.abs(latestCandle.close - previous) / previous * 10_000;
    return animateArenaProgress(185, (progress) => {
      const eased = progress * progress * (3 - 2 * progress);
      dot.style.opacity = String(Math.min(.95, .54 + bps * .045) * (1 - eased) + .47 * eased);
    });
  }, [latestCandle?.close, numbers, latestCandle]);

  useEffect(() => {
    const pin = confirmed.current;
    const field = burst.current;
    if (!event || !pin || !field || !ready || !motion || event.symbol !== symbol || !claimEvent?.(event.key)) return;
    const time = arenaVisualAnchor(previousRows.current.rows, event, interval);
    const full = Boolean(executionIntensity && executionIntensity !== "off" && executionIntensity !== "minimal"
      && (event.kind === "long" || event.kind === "short" || event.realizedNetPnl != null));
    field.hidden = !full;
    field.dataset.kind = event.kind;
    field.dataset.level = executionIntensity ?? "minimal";
    field.dataset.exit = String(event.realizedNetPnl != null);
    field.style.removeProperty("--burst-region-height");
    burstEvent.current = full ? event : null;
    pin.dataset.event = event.kind;
    pin.dataset.eventId = event.key;
    pin.dataset.time = time == null ? "" : String(time);
    pin.dataset.price = String(event.price);
    reposition.current?.();
    cancelEventAnimation.current();
    pin.hidden = time == null;
    const duration = arenaEventDurationMs(event.kind);
    const receipt = pin.querySelector<HTMLElement>(".arena-event-receipt");
    if (receipt) {
      receipt.hidden = !showResult || event.realizedNetPnl == null;
      receipt.textContent = event.realizedNetPnl == null ? "" : `${event.closeLabel ?? "청산"} · ${event.realizedNetPnl > 0 ? "+" : ""}${event.realizedNetPnl.toLocaleString("ko-KR", { maximumFractionDigits: 8 })} USDT`;
    }
    cancelEventAnimation.current = animateArenaProgress(duration, (progress) => {
      const eased = progress * progress * (3 - 2 * progress);
      pin.style.setProperty("--arena-progress", String(progress));
      const compact = event.kind === "trailUpdate" || event.kind === "breakeven" || event.kind === "trail";
      pin.style.setProperty("--arena-ring-scale", String(compact ? 0.9 + eased * 1.35 : 0.65 + eased * 3.1));
      pin.style.setProperty("--arena-wave-scale", String(compact ? 1 + eased * 1.8 : 0.7 + eased * 3.7));
      pin.style.setProperty("--arena-travel", `${(event.kind === "long" ? -18 : event.kind === "short" ? 18 : 0) * eased}px`);
      pin.style.setProperty("--arena-trail-opacity", String((event.kind === "long" || event.kind === "short") ? (1 - eased) * .85 : 1 - eased));
      field.style.setProperty("--burst-progress", String(progress));
      field.style.setProperty("--burst-opacity", String(Math.min(1, progress * 12) * (1 - progress)));
      field.style.setProperty("--burst-shake", `${progress * duration < 110 ? Math.sin(progress * duration / 7) * 2 * (1 - progress * duration / 110) : 0}px`);
      if (progress >= 1) {
        pin.hidden = true;
        field.hidden = true;
        burstEvent.current = null;
        delete pin.dataset.event;
        delete pin.dataset.eventId;
      }
    });
    return () => { cancelEventAnimation.current(); pin.hidden = true; field.hidden = true; burstEvent.current = null; delete pin.dataset.event; delete pin.dataset.eventId; };
  }, [event, symbol, ready, claimEvent, motion, interval, executionIntensity, showResult]);

  return (
    <div className="arena-chart" data-testid="scalp-chart" data-candle-count={candles.length} data-candle-renderer={ready ? "arena-custom-material" : undefined}>
      <div className="arena-plot" ref={hostRef}>
        <div className="arena-chart-overlay" aria-hidden="true" ref={fx}>
          {ambient && ambient.level !== "off" ? (
            <div key={`${ambient.sessionId}:${symbol}`} className="arena-position-ambient" data-testid="arena-position-ambient"
              data-level={ambient.level} data-side={band?.side ?? "flat"}>
              <i className="arena-ambient-tint" data-direction="long" />
              <i className="arena-ambient-tint" data-direction="short" />
              <i className="arena-ambient-flow" data-direction="long" />
              <i className="arena-ambient-flow" data-direction="short" />
            </div>
          ) : null}
          <div className="arena-execution-burst" hidden ref={burst}><i className="arena-burst-sweep" /><i className="arena-burst-region" /><i className="arena-burst-level" /><i className="arena-burst-level" /><i className="arena-burst-level" /></div>
          <span className="arena-price-glow" hidden ref={glow} />
          <span className="arena-chart-confirmed" hidden ref={confirmed}>
            <i className="arena-event-wave" />
            <i className="arena-event-ring" />
            <i className="arena-event-trail" />
            <i className="arena-event-line" />
            <i className="arena-event-core" />
            {particles ? <i className="arena-event-sparks" /> : null}
            <span className="arena-event-receipt" hidden />
          </span>
          {pnl ? <span className="arena-chart-pnl">{pnl}</span> : null}
        </div>
        <div className="arena-chart-trade-markers" ref={markerLayer} role="group" aria-label="실제 체결 가격 거래 마커">
          {placedMarkers.map((marker) => {
            const displayPrice = marker.price.toLocaleString("en-US", { maximumFractionDigits: 12, useGrouping: false });
            const realized = marker.realizedNetPnl == null ? "" : ` · 실현 순손익 ${marker.realizedNetPnl > 0 ? "+" : ""}${marker.realizedNetPnl.toLocaleString("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
            const title = `${marker.label} · ${displayPrice} · ${arenaClockTime(marker.time)} KST${realized}`;
            const icon = { "entry-long": "M2 7l4-4 4 4M6 3v7", "entry-short": "M2 5l4 4 4-4M6 2v7", "exit-manual": "M3 3l6 6m0-6L3 9", "exit-take-profit": "m2 6 3 3 5-6", "exit-stop-loss": "M6 2v5m0 2v1", "exit-breakeven": "M3 4h6M3 8h6", "exit-trailing": "m2 8 3-4 2 3 3-4", "exit-time": "M6 2v4l3 2M6 1a5 5 0 1 0 0 10A5 5 0 0 0 6 1Z" }[marker.kind];
            return <span key={marker.key} className="arena-trade-marker-anchor" data-marker-kind={marker.kind}>
              {marker.offsetY !== 0 ? <i aria-hidden="true" className={`arena-trade-marker-leader${marker.offsetY < 0 ? " is-up" : " is-down"}`}
                style={{ left: `${marker.x}px`, top: `${Math.min(marker.y, marker.y + marker.offsetY)}px`, height: `${Math.abs(marker.offsetY)}px` }} /> : null}
              <button type="button" className={`arena-trade-marker is-${marker.kind}`} title={title} aria-label={title}
                style={{ left: `${marker.x}px`, top: `${marker.y + marker.offsetY}px` }}
              onPointerDown={(pointer) => pointer.stopPropagation()}>
              <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>
              </button>
            </span>;
          })}
        </div>
      </div>
      <p className="arena-chart-credit">
        <span>{ARENA_CHART_INTERVAL_LABELS[interval]} 캔들</span>
        <time
          data-testid="scalp-chart-time"
          data-time-ms={latestCandle?.time ?? ""}
          dateTime={arenaIsoTime(latestCandle?.time)}
        >
          봉 시작 KST {arenaClockTime(latestCandle?.time)}
        </time>
        <span className="arena-chart-library">Lightweight Charts</span>
        {quoteUpdatedAt != null ? <span className="arena-chart-source-note">호가 중앙값과 시각 기준이 다릅니다.</span> : null}
      </p>
    </div>
  );
}
