"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CandlePoint } from "@/src/lib/rextora/charts/types";
import { formatInstrumentPrice } from "@/src/lib/rextora/market/liveCandleUpdater";

export interface WorkspaceV3ChartProps {
  candles: CandlePoint[];
  symbol: string;
  baseAsset?: string;
  quoteAsset?: string;
  pricePrecision?: number | null;
  tickSize?: number | null;
  interval: string;
  showVolume: boolean;
}

interface DrawnGeometry {
  visibleCount: number;
  candleSlot: number;
  candleWidth: number;
  priceMin: number;
  priceMax: number;
  plotLeft: number;
  plotWidth: number;
}

function formatCrosshairTime(timestampMs: number, interval: string): string {
  const date = new Date(timestampMs);
  if (interval === "1h") {
    return date.toLocaleString("ko-KR", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function drawCandlesToCanvas(
  canvas: HTMLCanvasElement,
  candles: CandlePoint[],
  interval: string,
  pricePrecision: number | null | undefined,
  tickSize: number | null | undefined,
  viewCount: number,
  viewOffset: number,
  showVolume: boolean,
  hoverIndex: number | null,
  hoverY: number | null,
): DrawnGeometry | null {
  const parent = canvas.parentElement;
  if (!parent || candles.length === 0) return null;
  const rect = parent.getBoundingClientRect();
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const w = Math.max(260, Math.floor(rect.width));
  const h = Math.max(220, Math.floor(rect.height));

  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const clampedCount = Math.min(candles.length, Math.max(15, viewCount));
  const maxOffset = Math.max(0, candles.length - clampedCount);
  const clampedOffset = Math.min(maxOffset, Math.max(0, viewOffset));
  const start = Math.max(0, candles.length - clampedCount - clampedOffset);
  const visible = candles.slice(start, Math.min(candles.length, start + clampedCount));
  if (visible.length === 0) {
    ctx.restore();
    return null;
  }

  let hi = -Infinity;
  let lo = Infinity;
  let maxVol = 1;
  for (const c of visible) {
    if (c.high > hi) hi = c.high;
    if (c.low < lo) lo = c.low;
    const vol = c.volume ?? 0;
    if (vol > maxVol) maxVol = vol;
  }
  const spanPad = (hi - lo) * 0.08 || Math.max(1e-6, hi * 0.01);
  hi += spanPad;
  lo -= spanPad;

  // Measure price text width so multi-decimal instruments never clip on Y axis
  ctx.font = '12px "Pretendard Variable", sans-serif';
  const samplePriceText = formatInstrumentPrice(hi, { pricePrecision, tickSize });
  const measuredW = Math.ceil(ctx.measureText(samplePriceText).width);

  const padL = 8;
  const padR = Math.max(w < 440 ? 68 : 78, measuredW + 16);
  const padT = 16;
  const padB = 26;
  const plotW = Math.max(100, w - padL - padR);
  const volH = showVolume ? Math.floor((h - padT - padB) * 0.16) : 0;
  const priceH = Math.max(80, h - padT - padB - volH - (showVolume ? 10 : 0));

  const yOf = (price: number) => padT + ((hi - price) / (hi - lo || 1)) * priceH;
  const priceOfY = (y: number) => hi - ((y - padT) / (priceH || 1)) * (hi - lo);

  const last = visible[visible.length - 1]!;
  const lastY = yOf(last.close);

  ctx.textAlign = "left";
  for (let i = 0; i <= 4; i += 1) {
    const py = padT + (priceH * i) / 4;
    const pVal = hi - ((hi - lo) * i) / 4;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(w - padR, py);
    ctx.stroke();

    if (Math.abs(py - lastY) >= 18) {
      ctx.fillStyle = "#a0a9b8";
      ctx.fillText(
        formatInstrumentPrice(pVal, { pricePrecision, tickSize }),
        w - padR + 8,
        py + 4,
      );
    }
  }

  // Exact static candle geometry — completely independent of hover state
  const slot = plotW / visible.length;
  const bodyW = Math.max(2, Math.min(11, slot * 0.62));
  const clampedHover =
    hoverIndex != null && hoverIndex >= 0 && hoverIndex < visible.length
      ? hoverIndex
      : null;

  for (let idx = 0; idx < visible.length; idx += 1) {
    const c = visible[idx]!;
    const cx = padL + idx * slot + slot / 2;
    const up = c.close >= c.open;
    const col = up ? "#1cd898" : "#eb6674";

    if (clampedHover === idx) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.035)";
      ctx.fillRect(cx - slot / 2, padT, slot, h - padT - padB);
    }

    ctx.strokeStyle = col;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cx, yOf(c.high));
    ctx.lineTo(cx, yOf(c.low));
    ctx.stroke();

    const yTop = yOf(Math.max(c.open, c.close));
    const yBot = yOf(Math.min(c.open, c.close));
    ctx.fillStyle = col;
    ctx.fillRect(cx - bodyW / 2, yTop, bodyW, Math.max(1.5, yBot - yTop));

    if (showVolume) {
      const vh = ((c.volume ?? 0) / maxVol) * volH;
      ctx.fillStyle = up ? "rgba(28, 216, 152, 0.22)" : "rgba(235, 102, 116, 0.22)";
      ctx.fillRect(cx - bodyW / 2, h - padB - vh, bodyW, vh);
    }
  }

  // Current price dashed line & right-axis pill
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = "rgba(28, 216, 152, 0.48)";
  ctx.beginPath();
  ctx.moveTo(padL, lastY);
  ctx.lineTo(w - padR, lastY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = "#1cd898";
  ctx.fillRect(w - padR + 3, lastY - 10, padR - 5, 20);
  ctx.fillStyle = "#041d15";
  ctx.font = '650 12px "Pretendard Variable", sans-serif';
  ctx.textAlign = "left";
  ctx.fillText(
    formatInstrumentPrice(last.close, { pricePrecision, tickSize }),
    w - padR + 7,
    lastY + 4,
  );

  // X-axis boundary timestamps (>= 12px)
  ctx.fillStyle = "#a0a9b8";
  ctx.font = '12px "Pretendard Variable", sans-serif';
  ctx.textAlign = "left";
  ctx.fillText(formatCrosshairTime(visible[0]!.time, interval), padL, h - 7);
  ctx.textAlign = "right";
  ctx.fillText(formatCrosshairTime(last.time, interval), w - padR, h - 7);

  // Crosshair overlay (hairline + price & time pills) without altering candle geometry
  if (clampedHover != null) {
    const hovered = visible[clampedHover]!;
    const hx = padL + clampedHover * slot + slot / 2;
    const hy =
      hoverY != null
        ? Math.max(padT, Math.min(padT + priceH, hoverY))
        : Math.max(padT, Math.min(padT + priceH, yOf(hovered.close)));

    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, padT);
    ctx.lineTo(hx, h - padB);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(padL, hy);
    ctx.lineTo(w - padR, hy);
    ctx.stroke();
    ctx.setLineDash([]);

    // Crosshair Y-axis price pill
    const crossPrice = hoverY != null ? priceOfY(hy) : hovered.close;
    ctx.fillStyle = "#263044";
    ctx.fillRect(w - padR + 3, hy - 10, padR - 5, 20);
    ctx.fillStyle = "#f1f3f7";
    ctx.font = '600 12px "Pretendard Variable", sans-serif';
    ctx.textAlign = "left";
    ctx.fillText(
      formatInstrumentPrice(crossPrice, { pricePrecision, tickSize }),
      w - padR + 7,
      hy + 4,
    );

    // Crosshair X-axis timestamp pill
    const timeLabel = formatCrosshairTime(hovered.time, interval);
    const pillW = Math.ceil(ctx.measureText(timeLabel).width) + 12;
    const pillX = Math.max(padL, Math.min(w - padR - pillW, hx - pillW / 2));
    ctx.fillStyle = "#263044";
    ctx.fillRect(pillX, h - 22, pillW, 18);
    ctx.fillStyle = "#f1f3f7";
    ctx.textAlign = "center";
    ctx.fillText(timeLabel, pillX + pillW / 2, h - 9);
  }

  ctx.restore();
  return {
    visibleCount: visible.length,
    candleSlot: Number(slot.toFixed(4)),
    candleWidth: Number(bodyW.toFixed(4)),
    priceMin: Number(lo.toFixed(8)),
    priceMax: Number(hi.toFixed(8)),
    plotLeft: padL,
    plotWidth: plotW,
  };
}

export function WorkspaceV3Chart({
  candles,
  symbol,
  baseAsset,
  quoteAsset,
  pricePrecision,
  tickSize,
  interval,
  showVolume,
}: WorkspaceV3ChartProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const geometryRef = useRef<DrawnGeometry | null>(null);
  const dragStateRef = useRef<{ active: boolean; lastX: number }>({
    active: false,
    lastX: 0,
  });
  const prevTailTimeRef = useRef<number | null>(candles.at(-1)?.time ?? null);

  const [viewCount, setViewCount] = useState(60);
  const [viewOffset, setViewOffset] = useState(0);
  const [panMode, setPanMode] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [pointerHover, setPointerHover] = useState<{ index: number; y: number } | null>(
    null,
  );
  const [fsHover, setFsHover] = useState<{ index: number; y: number } | null>(null);

  // Preserve user historical scroll position if viewing older candles during a rollover;
  // when at latest candle (viewOffset === 0), stay anchored on latest.
  useEffect(() => {
    const nextTail = candles.at(-1)?.time ?? null;
    const prevTail = prevTailTimeRef.current;
    prevTailTimeRef.current = nextTail;
    if (prevTail != null && nextTail != null && nextTail > prevTail) {
      queueMicrotask(() => {
        setViewOffset((offset) => (offset > 0 ? offset + 1 : 0));
      });
    }
  }, [candles]);

  const clampedCount = Math.min(candles.length, Math.max(15, viewCount));
  const maxOffset = Math.max(0, candles.length - clampedCount);
  const clampedOffset = Math.min(maxOffset, Math.max(0, viewOffset));
  const viewStart = Math.max(0, candles.length - clampedCount - clampedOffset);
  const visibleSlice = candles.slice(
    viewStart,
    Math.min(candles.length, viewStart + clampedCount),
  );
  const hudCandle =
    pointerHover != null &&
    pointerHover.index >= 0 &&
    pointerHover.index < visibleSlice.length
      ? visibleSlice[pointerHover.index]
      : visibleSlice.at(-1);

  const candleDeltaPct =
    hudCandle && hudCandle.open > 0
      ? ((hudCandle.close - hudCandle.open) / hudCandle.open) * 100
      : null;

  const paintMain = useCallback(() => {
    if (!mainCanvasRef.current) return;
    const geom = drawCandlesToCanvas(
      mainCanvasRef.current,
      candles,
      interval,
      pricePrecision,
      tickSize,
      viewCount,
      viewOffset,
      showVolume,
      pointerHover?.index ?? null,
      pointerHover?.y ?? null,
    );
    if (geom) {
      geometryRef.current = geom;
      const stage = stageRef.current;
      if (stage) {
        stage.dataset.visibleCount = String(geom.visibleCount);
        stage.dataset.candleSlot = String(geom.candleSlot);
        stage.dataset.candleWidth = String(geom.candleWidth);
        stage.dataset.priceMin = String(geom.priceMin);
        stage.dataset.priceMax = String(geom.priceMax);
      }
    }
  }, [
    candles,
    interval,
    pointerHover,
    pricePrecision,
    showVolume,
    tickSize,
    viewCount,
    viewOffset,
  ]);

  const paintFullscreen = useCallback(() => {
    if (!fullscreenOpen || !fsCanvasRef.current) return;
    drawCandlesToCanvas(
      fsCanvasRef.current,
      candles,
      interval,
      pricePrecision,
      tickSize,
      viewCount,
      viewOffset,
      showVolume,
      fsHover?.index ?? null,
      fsHover?.y ?? null,
    );
  }, [
    candles,
    fsHover,
    fullscreenOpen,
    interval,
    pricePrecision,
    showVolume,
    tickSize,
    viewCount,
    viewOffset,
  ]);

  // Synchronous canvas redraw on state updates — zero hover-triggered morph animation
  useEffect(() => {
    paintMain();
    paintFullscreen();
  }, [paintMain, paintFullscreen]);

  // Redraw cleanly on container resize (never triggers on mouse hover)
  useEffect(() => {
    const onResize = () => {
      paintMain();
      paintFullscreen();
    };
    window.addEventListener("resize", onResize);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && stageRef.current) {
      observer = new ResizeObserver(onResize);
      observer.observe(stageRef.current);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [paintFullscreen, paintMain]);

  const zoomChart = useCallback(
    (factor: number) => {
      setViewCount((prev) =>
        Math.max(20, Math.min(candles.length || 120, Math.round(prev * factor))),
      );
    },
    [candles.length],
  );

  // Non-passive native wheel listener so zoom does not scroll the page or log passive warnings
  useEffect(() => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomChart(e.deltaY > 0 ? 1.15 : 0.85);
    };
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", handleWheel);
    };
  }, [zoomChart]);

  useEffect(() => {
    if (!fullscreenOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreenOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreenOpen]);

  const computeHoverCoords = (
    clientX: number,
    clientY: number,
    target: HTMLCanvasElement,
  ): { index: number; y: number } => {
    const rect = target.getBoundingClientRect();
    const geom = geometryRef.current;
    const padL = geom?.plotLeft ?? 8;
    const plotW = geom?.plotWidth ?? Math.max(100, rect.width - 82);
    const idx = Math.floor(((clientX - rect.left - padL) / plotW) * visibleSlice.length);
    return {
      index: Math.max(0, Math.min(Math.max(0, visibleSlice.length - 1), idx)),
      y: clientY - rect.top,
    };
  };

  const displayPair =
    baseAsset && quoteAsset ? `${baseAsset}/${quoteAsset}` : symbol;

  return (
    <div data-testid="candlestick-chart-root">
      {/* Fixed-height OHLCV HUD & 7-button V3 toolbar */}
      <div className="ws-v3-chart-subbar">
        <div
          className="ws-v3-ohlcv-line tnum"
          data-testid="chart-ohlcv-hud"
          data-hud-mode={pointerHover ? "crosshair" : "latest"}
        >
          <span className="ws-v3-ohlcv-pair">
            {displayPair} · {interval}
          </span>
          <span className="ws-v3-ohlcv-time" data-testid="chart-ohlcv-time">
            {hudCandle ? formatCrosshairTime(hudCandle.time, interval) : "—"}
          </span>
          <span>
            시<b>{hudCandle ? formatInstrumentPrice(hudCandle.open, { pricePrecision, tickSize }) : "—"}</b>
          </span>
          <span>
            고<b>{hudCandle ? formatInstrumentPrice(hudCandle.high, { pricePrecision, tickSize }) : "—"}</b>
          </span>
          <span>
            저<b>{hudCandle ? formatInstrumentPrice(hudCandle.low, { pricePrecision, tickSize }) : "—"}</b>
          </span>
          <span>
            종<b>{hudCandle ? formatInstrumentPrice(hudCandle.close, { pricePrecision, tickSize }) : "—"}</b>
          </span>
          <span>
            량
            <b>
              {hudCandle?.volume != null
                ? Math.round(hudCandle.volume).toLocaleString("en-US")
                : "—"}
            </b>
          </span>
          {candleDeltaPct != null ? (
            <span
              className={candleDeltaPct >= 0 ? "is-up-txt" : "is-down-txt"}
              style={{ fontWeight: 620 }}
            >
              {candleDeltaPct >= 0 ? "+" : ""}
              {candleDeltaPct.toFixed(2)}%
            </span>
          ) : null}
        </div>

        <div
          className="ws-v3-chart-icon-bar"
          role="toolbar"
          aria-label="차트 도구"
          data-testid="chart-toolbar"
        >
          <button
            type="button"
            className="ws-v3-ico-tool"
            aria-pressed={panMode}
            aria-label="차트 탐색"
            title="차트 탐색(드래그)"
            onClick={() => setPanMode((v) => !v)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20" />
            </svg>
          </button>
          <button
            type="button"
            className="ws-v3-ico-tool"
            aria-label="확대"
            title="확대"
            onClick={() => zoomChart(0.75)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.35-4.35M11 8v6M8 11h6" />
            </svg>
          </button>
          <button
            type="button"
            className="ws-v3-ico-tool"
            aria-label="축소"
            title="축소"
            onClick={() => zoomChart(1.35)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.35-4.35M8 11h6" />
            </svg>
          </button>
          <button
            type="button"
            className="ws-v3-ico-tool"
            aria-label="전체 보기"
            title="전체 봉 보기"
            onClick={() => {
              setViewCount(candles.length || 120);
              setViewOffset(0);
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
          </button>
          <button
            type="button"
            className="ws-v3-ico-tool"
            aria-label="기본 구간"
            title="기본 60봉 복원"
            onClick={() => {
              setViewCount(60);
              setViewOffset(0);
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
          </button>
          <button
            type="button"
            className="ws-v3-ico-tool"
            aria-label="전체화면"
            title="전체화면"
            onClick={() => setFullscreenOpen(true)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
            </svg>
          </button>
          <button
            type="button"
            className="ws-v3-ico-tool"
            aria-pressed={helpOpen}
            aria-label="차트 도움말"
            title="차트 도움말"
            data-testid="chart-help"
            onClick={() => setHelpOpen((v) => !v)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <circle cx="12" cy="12" r="9" />
              <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
              <path d="M12 17h.01" />
            </svg>
          </button>
        </div>
      </div>

      {/* Borderless Chart Canvas Stage */}
      <div
        ref={stageRef}
        className={`ws-v3-chart-stage${panMode ? " is-pan" : ""}`}
        data-testid="chart-shell"
        data-view-count={clampedCount}
        data-view-offset={clampedOffset}
      >
        <canvas
          ref={mainCanvasRef}
          data-testid="workspace-chart-canvas"
          onDoubleClick={() => {
            setViewCount(60);
            setViewOffset(0);
          }}
          onMouseDown={(e) => {
            dragStateRef.current = { active: true, lastX: e.clientX };
          }}
          onMouseUp={() => {
            dragStateRef.current.active = false;
          }}
          onMouseLeave={() => {
            dragStateRef.current.active = false;
            setPointerHover(null);
          }}
          onMouseMove={(e) => {
            setPointerHover(computeHoverCoords(e.clientX, e.clientY, e.currentTarget));
            if (
              dragStateRef.current.active &&
              panMode &&
              Math.abs(e.clientX - dragStateRef.current.lastX) > 10
            ) {
              const delta = e.clientX > dragStateRef.current.lastX ? 2 : -2;
              dragStateRef.current.lastX = e.clientX;
              setViewOffset((prev) => Math.max(0, Math.min(maxOffset, prev + delta)));
            }
          }}
        />
        {helpOpen ? (
          <div
            className="ws-v3-chart-help-pop is-open"
            role="dialog"
            aria-label="차트 도움말"
          >
            <strong style={{ display: "block", marginBottom: 4, color: "#f1f3f7" }}>
              차트 조작 안내
            </strong>
            마우스 휠 또는 확대/축소 버튼으로 봉 간격을 조절하고, 탐색 아이콘 선택 후 드래그해 과거 봉을 살펴볼 수 있습니다. 차트를 더블클릭하면 기본 60봉 구간으로 복원됩니다.
          </div>
        ) : null}
      </div>

      {fullscreenOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              className="ws-v3-backdrop is-open"
              role="dialog"
              aria-modal="true"
              aria-label="차트 전체화면"
              onClick={(e) => {
                if (e.target === e.currentTarget) setFullscreenOpen(false);
              }}
            >
              <div className="ws-v3-modal-surface is-wide">
                <div className="ws-v3-modal-head">
                  <h2>
                    {displayPair} · {interval}
                  </h2>
                  <button
                    type="button"
                    className="ws-v3-btn ws-v3-btn-sm ws-v3-btn-ghost"
                    onClick={() => setFullscreenOpen(false)}
                  >
                    닫기
                  </button>
                </div>
                <div
                  style={{
                    height: 520,
                    background: "#080a0f",
                    borderRadius: 8,
                    overflow: "hidden",
                  }}
                >
                  <canvas
                    ref={fsCanvasRef}
                    style={{ width: "100%", height: "100%", display: "block" }}
                    onMouseLeave={() => setFsHover(null)}
                    onMouseMove={(e) =>
                      setFsHover(computeHoverCoords(e.clientX, e.clientY, e.currentTarget))
                    }
                  />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
