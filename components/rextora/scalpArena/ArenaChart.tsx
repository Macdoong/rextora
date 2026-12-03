"use client";

import { useEffect, useRef, useState } from "react";
import type { IChartApi, ISeriesApi, ISeriesMarkersPluginApi, Time, UTCTimestamp } from "lightweight-charts";
import type { CandleBar } from "@/src/lib/rextora/scalpArena/types";
import { arenaChartDateTime, arenaChartTickTime, arenaClockTime, arenaIsoTime } from "./arenaDisplay";

export interface ArenaChartLine {
  price: number;
  color: string;
  label: string;
}

export interface ArenaChartMarker {
  time: number;
  price: number;
  kind: "entry-long" | "entry-short" | "exit";
}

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

function bars(candles: CandleBar[]) {
  const map = new Map<number, CandleBar>();
  for (const bar of candles) {
    const time = Math.floor(bar.time / 1000);
    if (time > 0 && Number.isFinite(bar.close)) map.set(time, bar);
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]);
}

export function ArenaChart({
  symbol,
  candles,
  quoteUpdatedAt,
  lines,
  markers = [],
  theme = ARENA_CHART_THEME_DEFAULT,
}: {
  symbol: string;
  candles: CandleBar[];
  quoteUpdatedAt?: number | null;
  lines: ArenaChartLine[];
  markers?: ArenaChartMarker[];
  theme?: ArenaChartTheme;
  motion?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const markerRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const fitted = useRef("");
  const fitting = useRef(false);
  const userScaled = useRef(false);
  const scaleRef = useRef<{ hi: number; lo: number } | null>(null);
  const [ready, setReady] = useState(false);
  const latestCandle = [...candles]
    .filter((candle) => Number.isFinite(candle.time) && Number.isFinite(candle.close))
    .sort((left, right) => left.time - right.time)
    .at(-1);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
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
          background: { type: charts.ColorType.Solid, color: theme.background },
          textColor: theme.textColor,
          fontSize: 12,
          ...(theme.fontFamily ? { fontFamily: theme.fontFamily } : {}),
        },
        grid: {
          vertLines: { color: theme.gridColor },
          horzLines: { color: theme.gridColor },
        },
        rightPriceScale: { borderColor: theme.borderColor },
        timeScale: {
          borderColor: theme.borderColor,
          timeVisible: true,
          secondsVisible: false,
          tickMarkFormatter: (time: Time) => arenaChartTickTime(time),
        },
        localization: {
          locale: "ko-KR",
          dateFormat: "yyyy.MM.dd",
          timeFormatter: (time: Time) => arenaChartDateTime(time),
        },
        crosshair: { mode: charts.CrosshairMode.Normal },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
      });
      const candleSeries = chart.addSeries(charts.CandlestickSeries, {
        upColor: theme.upColor,
        downColor: theme.downColor,
        borderVisible: false,
        wickUpColor: theme.upColor,
        wickDownColor: theme.downColor,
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
      markerRef.current = charts.createSeriesMarkers(candleSeries, []);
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
      markerRef.current = null;
      setReady(false);
    };
  }, [theme]);

  useEffect(() => {
    const candleSeries = candleRef.current;
    const volumeSeries = volumeRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !volumeSeries || !chart) return;
    const rows = bars(candles);
    candleSeries.setData(rows.map(([time, bar]) => ({
      time: time as UTCTimestamp,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
    })));
    volumeSeries.setData(rows.map(([time, bar]) => ({
      time: time as UTCTimestamp,
      value: bar.volume,
      color: bar.close >= bar.open ? theme.volumeUpColor : theme.volumeDownColor,
    })));
    const hi = rows.reduce((max, row) => Math.max(max, row[1].high), 0);
    const lo = rows.reduce((min, row) => Math.min(min, row[1].low), Number.POSITIVE_INFINITY);
    const previous = scaleRef.current;
    const jumped = !previous || previous.hi <= 0 || hi / previous.hi > 1.25 || hi / previous.hi < 0.8;
    if (rows.length > 0 && (fitted.current !== symbol || jumped)) {
      fitting.current = true;
      chart.timeScale().fitContent();
      candleSeries.priceScale().applyOptions({ autoScale: true });
      fitting.current = false;
      fitted.current = symbol;
      scaleRef.current = { hi, lo };
    }
  }, [candles, ready, symbol, theme]);

  useEffect(() => {
    const host = hostRef.current;
    const chart = chartRef.current;
    if (!host || !chart) return;
    const observer = new ResizeObserver(() => {
      if (userScaled.current || host.clientWidth < 40) return;
      fitting.current = true;
      chart.timeScale().fitContent();
      fitting.current = false;
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [ready]);

  useEffect(() => {
    if (!markerRef.current) return;
    const times = bars(candles).map(([time]) => time);
    const nearest = (ms: number) => {
      const target = Math.floor(ms / 1000);
      let best: number | null = null;
      let distance = Number.POSITIVE_INFINITY;
      for (const time of times) {
        const delta = Math.abs(time - target);
        if (delta < distance) {
          distance = delta;
          best = time;
        }
      }
      return best;
    };
    const seen = new Set<string>();
    const next = [];
    for (const marker of markers) {
      const time = nearest(marker.time);
      if (time == null) continue;
      const key = `${time}:${marker.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      next.push({
        time: time as UTCTimestamp,
        position: marker.kind === "exit" ? "aboveBar" as const : "belowBar" as const,
        color: marker.kind === "entry-short" ? theme.entryShortColor : marker.kind === "exit" ? theme.exitColor : theme.entryLongColor,
        shape: marker.kind === "entry-short" ? "arrowDown" as const : marker.kind === "exit" ? "circle" as const : "arrowUp" as const,
        text: "",
      });
    }
    markerRef.current.setMarkers(next);
  }, [candles, markers, ready, theme]);

  useEffect(() => {
    const series = candleRef.current;
    if (!series) return;
    const existing = series.priceLines();
    for (const line of existing) series.removePriceLine(line);
    const finite = lines.filter((line) => Number.isFinite(line.price));
    const last = bars(candles).at(-1)?.[1].close;
    const nearLast = last != null && finite.some((line) => Math.abs(line.price - last) / Math.max(Math.abs(last), 1e-9) < 0.0015);
    series.applyOptions({ lastValueVisible: !nearLast, priceLineVisible: !nearLast });
    const rank = (label: string) => (/손절|추적/.test(label) ? 0 : /익절/.test(label) ? 1 : 2);
    const ordered = [...finite].sort((a, b) => rank(a.label) - rank(b.label));
    const shown: number[] = [];
    for (const line of ordered) {
      const clash = shown.some((price) => Math.abs(price - line.price) / Math.max(Math.abs(price), 1e-9) < 0.003);
      if (!clash) shown.push(line.price);
      series.createPriceLine({
        price: line.price,
      color: line.color,
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: !clash,
        title: clash ? "" : line.label,
      });
    }
  }, [lines, candles, ready]);

  return (
    <div className="arena-chart" data-testid="scalp-chart" data-candle-count={candles.length}>
      <div className="arena-plot" ref={hostRef} />
      <p className="arena-chart-credit">
        <span>1분봉 종가</span>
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
