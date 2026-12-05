import type { CustomData, CustomSeriesOptions, CustomSeriesWhitespaceData, ICustomSeriesPaneRenderer, ICustomSeriesPaneView, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, PaneRendererCustomData, Time, UTCTimestamp } from "lightweight-charts";
import type { ArenaChartEvent, ArenaChartRow } from "./arenaChartPresentation";
import { animateArenaProgress } from "./arenaAnimationClock";
import type { ArenaChartInterval } from "@/src/lib/rextora/scalpArena/arenaCandleAggregation";

export type ArenaChartBand = { entry: number; target: number; stop: number; mark?: number | null; side: "long" | "short" };
export interface ArenaCandleItem extends CustomData<Time> { open: number; high: number; low: number; close: number }

const UP = { light: "#a0f5df", mid: "#49c8a7", dark: "#287d71", wick: "#8ac9bb" };
const DOWN = { light: "#ffc0ca", mid: "#ec8298", dark: "#9f405c", wick: "#d698aa" };

/** Bitmap silhouette of the Lightweight Charts 5.0.9 native candle. */
export function arenaCandlePixelWidth(spacing: number, ratio: number): number {
  const wick = Math.max(1, Math.floor(ratio));
  const coefficient = 1 - .2 * Math.atan(Math.max(4, spacing) - 4) / (Math.PI * .5);
  const width = spacing >= 2.5 && spacing <= 4 ? Math.floor(3 * ratio)
    : Math.max(wick, Math.min(Math.floor(spacing * coefficient * ratio), Math.floor(spacing * ratio)));
  return width >= 2 && width % 2 !== wick % 2 ? width - 1 : width;
}

/** The material paints the real candlestick series, not a transient canvas overlay. */
export class ArenaCandlePane implements ICustomSeriesPaneView<Time, ArenaCandleItem> {
  private pane: PaneRendererCustomData<Time, ArenaCandleItem> | null = null;
  private readonly painter: ICustomSeriesPaneRenderer = { draw: (target, project) => {
    const pane = this.pane;
    const range = pane?.visibleRange;
    if (!pane || !range) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: dx, verticalPixelRatio: dy }) => {
      const width = arenaCandlePixelWidth(pane.barSpacing, dx);
      const wickWidth = Math.min(width, Math.max(1, Math.floor(dx)));
      let previous = -Infinity;
      for (let i = range.from; i < range.to; i++) {
        const item = pane.bars[i];
        if (!item) continue;
        const bar = item.originalData;
        const raw = [project(bar.open), project(bar.high), project(bar.low), project(bar.close)];
        if (raw.some((y) => y === null || !Number.isFinite(y))) continue;
        const [open, high, low, close] = raw.map((y) => Math.round(y! * dy)) as [number, number, number, number];
        const top = Math.min(open, close), height = Math.abs(open - close) + 1;
        const x = Math.round(item.x * dx);
        const left = x - Math.floor(width / 2), right = left + width - 1;
        // Match native rasterization: keep adjacent bodies on separate pixels.
        const start = Math.min(right, Math.max(left, previous + 1));
        previous = right;
        const material = bar.close >= bar.open ? UP : DOWN;
        ctx.fillStyle = material.wick;
        ctx.fillRect(x - Math.floor(wickWidth / 2), Math.min(high, low), wickWidth, Math.abs(low - high) + 1);
        if (right - start >= 4 && height >= 2) {
          const gradient = ctx.createLinearGradient(start, top, right + 1, top);
          gradient.addColorStop(0, material.light);
          gradient.addColorStop(.24, material.mid);
          gradient.addColorStop(.65, material.mid);
          gradient.addColorStop(1, material.dark);
          ctx.fillStyle = gradient;
        } else {
          ctx.fillStyle = material.mid;
        }
        ctx.fillRect(start, top, right - start + 1, height);
        if (right > start && height >= 4) {
          ctx.fillStyle = material.light;
          ctx.fillRect(start, top, right - start + 1, 1);
          ctx.fillStyle = material.dark;
          ctx.fillRect(start + 1, top + height - 1, right - start, 1);
        }
      }
    });
  } };

  constructor(private readonly defaults: CustomSeriesOptions) {}
  renderer() { return this.painter; }
  update(data: PaneRendererCustomData<Time, ArenaCandleItem>) { this.pane = data; }
  priceValueBuilder(row: ArenaCandleItem) { return [row.high, row.low, row.close]; }
  isWhitespace(data: ArenaCandleItem | CustomSeriesWhitespaceData<Time>): data is CustomSeriesWhitespaceData<Time> { return !("close" in data); }
  defaultOptions() { return this.defaults; }
  destroy() { this.pane = null; }
}

export function createArenaPositionBands(series: ISeriesApi<"Custom">) {
  let band: ArenaChartBand | undefined;
  let bandOpacity = 1;
  let fadingBand = false;
  let displayMark: number | null = null;
  let requestUpdate = () => {};
  let cancelMarkTransition = () => {};
  let cancelBandTransition = () => {};
  const zones: IPrimitivePaneView = {
    zOrder: () => "bottom",
    renderer: () => ({ draw: (target) => {
      const active = band;
      if (!active) return;
      const entry = series.priceToCoordinate(active.entry);
      if (entry == null) return;
      const protectedProfit = active.side === "long" ? active.stop >= active.entry : active.stop <= active.entry;
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
        const previousAlpha = ctx.globalAlpha;
        ctx.globalAlpha = previousAlpha * bandOpacity;
        const levels: Array<readonly [number, string]> = [
          [active.target, "rgba(53,212,172,.07)"],
          [active.stop, protectedProfit ? "rgba(153,137,220,.075)" : "rgba(244,119,145,.07)"],
        ];
        if (displayMark != null && Number.isFinite(displayMark)) {
          const favorable = active.side === "long" ? displayMark >= active.entry : displayMark <= active.entry;
          levels.push([displayMark, favorable ? "rgba(53,212,172,.12)" : "rgba(244,119,145,.12)"]);
        }
        for (const [price, color] of levels) {
          const y = series.priceToCoordinate(price);
          const span = y == null ? null : arenaVisibleBandSpan(y, entry, height);
          if (!span) continue;
          ctx.fillStyle = color;
          ctx.fillRect(0, span.top, width, span.bottom - span.top);
        }
        ctx.globalAlpha = previousAlpha;
      });
    } }),
  };
  const views = [zones];
  const primitive: ISeriesPrimitive<Time> = {
    attached: (p) => { requestUpdate = p.requestUpdate; },
    paneViews: () => views,
    detached: () => { cancelMarkTransition(); cancelBandTransition(); requestUpdate = () => {}; },
  };
  series.attachPrimitive(primitive);
  return (next?: ArenaChartBand, animate = false) => {
    const changed = band?.entry !== next?.entry || band?.target !== next?.target || band?.stop !== next?.stop || band?.side !== next?.side;
    const nextMark = next?.mark != null && Number.isFinite(next.mark) ? next.mark : null;
    const markChanged = displayMark !== nextMark;
    if (!next && band && animate && !fadingBand) {
      cancelBandTransition();
      fadingBand = true;
      cancelMarkTransition();
      cancelMarkTransition = () => {};
      displayMark = null;
      cancelBandTransition = animateArenaProgress(420, (progress) => {
        bandOpacity = 1 - progress;
        if (progress >= 1) {
          band = undefined;
          fadingBand = false;
        }
        requestUpdate();
      });
    } else if (next) {
      cancelBandTransition();
      fadingBand = false;
      bandOpacity = 1;
      band = next;
    } else if (!animate) {
      cancelBandTransition();
      fadingBand = false;
      bandOpacity = 1;
      band = undefined;
    }
    if (markChanged) {
      cancelMarkTransition();
      if (animate && band && displayMark != null && nextMark != null) {
        const from = displayMark;
        cancelMarkTransition = animateArenaProgress(180, (progress) => {
          const eased = progress * progress * (3 - 2 * progress);
          displayMark = from + (nextMark - from) * eased;
          requestUpdate();
        });
      } else {
        displayMark = nextMark;
      }
    }
    if (changed || markChanged || !next || fadingBand) requestUpdate();
  };
}

/** Avoid shading the full plot when a risk level lies beyond the visible price range. */
export function arenaVisibleBandSpan(levelY: number, entryY: number, height: number): { top: number; bottom: number } | null {
  if (![levelY, entryY, height].every(Number.isFinite) || height <= 0
    || levelY < 0 || levelY > height || entryY < 0 || entryY > height || levelY === entryY) return null;
  const top = Math.min(levelY, entryY);
  const bottom = Math.max(levelY, entryY);
  return bottom > top ? { top, bottom } : null;
}

export function arenaVisualAnchor(rows: readonly ArenaChartRow[], event: Pick<ArenaChartEvent, "time">, interval: ArenaChartInterval = 60_000): UTCTimestamp | undefined {
  const time = Math.floor(event.time / 1000);
  const bucketSeconds = interval / 1000;
  for (let i = rows.length - 1; i >= 0; i--) {
    const start = rows[i]![0];
    if (start <= time && time < start + bucketSeconds) return start as UTCTimestamp;
  }
  return undefined;
}
