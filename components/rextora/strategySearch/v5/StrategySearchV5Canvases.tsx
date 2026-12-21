"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  V5_TIMEFRAMES,
  isV5ReducedMotion,
  type ScatterPointV5,
  type ThroughputPointV5,
  type V5FamilyBucket,
} from "./v5Constants";
import type { BeginnerPresetId } from "../formDefaults";
import { drawH26Distribution } from "./h26DistributionRenderer";

const isReducedMotion = isV5ReducedMotion;

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function prepCanvas(
  canvas: HTMLCanvasElement | null,
  cssW: number,
  cssH: number,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  if (!canvas) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(10, Math.floor(cssW));
  const h = Math.max(10, Math.floor(cssH));
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

// The host owns the responsive geometry; drawing pixels follow it rather than
// stretching a fixed-size bitmap. Observe the host, not the canvas we resize.
function observeChartSize(host: HTMLDivElement | null, redraw: () => void) {
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(redraw);
  if (host) observer?.observe(host);
  window.addEventListener("resize", redraw);
  return () => {
    observer?.disconnect();
    window.removeEventListener("resize", redraw);
  };
}

function seedFromSymbol(sym: string): number {
  let h = 17;
  for (let i = 0; i < sym.length; i += 1) {
    h = (h * 31 + sym.charCodeAt(i)) % 997;
  }
  return h;
}

function buildEducationalCandles(sym: string, tfId: string, count: number) {
  const tf = V5_TIMEFRAMES.find((t) => t.id === tfId) ?? V5_TIMEFRAMES[3];
  const symSeed = seedFromSymbol(sym);
  const out: Array<{ o: number; c: number; hi: number; lo: number; vol: number }> = [];
  let v = 42 + (symSeed % 18);
  for (let i = 0; i < count; i += 1) {
    const wave =
      Math.sin((i + symSeed * 0.13) * 0.36) * 8 * tf.amp +
      Math.cos((i * 0.7 + symSeed) * 0.21) * 5.2 * tf.amp;
    const o = Math.max(14, Math.min(84, v));
    const c = Math.max(14, Math.min(86, v + wave * 0.48 + (symSeed % 7 > 3 ? 0.5 : -0.35)));
    const hi = Math.min(93, Math.max(o, c) + 3 + ((i * 7 + symSeed) % 5));
    const lo = Math.max(7, Math.min(o, c) - 3 - ((i * 11 + symSeed) % 5));
    const vol = 22 + Math.abs(c - o) * 3.8 + ((i * 13 + symSeed) % 19);
    out.push({ o, c, hi, lo, vol });
    v = c;
  }
  return out;
}

/* ============================================================================
   1. STAGE 1 — HIGH-DPI EDUCATIONAL CANDLE DENSITY MORPH (420ms transition)
   ============================================================================ */
export function Stage1MarketCanvas(props: {
  symbol: string;
  timeframe: string;
}) {
  const { symbol, timeframe } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animRef = useRef<{
    fromKey: string;
    toKey: string;
    startTs: number;
    dur: number;
  }>({
    fromKey: `${symbol}_${timeframe}`,
    toKey: `${symbol}_${timeframe}`,
    startTs: 0,
    dur: 420,
  });

  useEffect(() => {
    const curKey = `${symbol}_${timeframe}`;
    if (animRef.current.toKey !== curKey) {
      animRef.current.fromKey = animRef.current.toKey;
      animRef.current.toKey = curKey;
      animRef.current.startTs = performance.now();
    }
  }, [symbol, timeframe]);

  useEffect(() => {
    let raf = 0;
    const draw = (now: number) => {
      const canvas = canvasRef.current;
      const host = hostRef.current;
      if (canvas && host) {
        const cw = Math.max(280, host.clientWidth || 520);
          const ch = Math.max(180, host.clientHeight || 264);
        const res = prepCanvas(canvas, cw, ch);
        if (res) {
          const { ctx, w, h } = res;
          const tf = V5_TIMEFRAMES.find((t) => t.id === timeframe) ?? V5_TIMEFRAMES[3];
          const reduced = isReducedMotion();
          const rawT = reduced ? 1 : (now - animRef.current.startTs) / animRef.current.dur;
          const t = easeOutCubic(rawT);

          ctx.clearRect(0, 0, w, h);
          const [prevSym, prevTf] = (animRef.current.fromKey || `${symbol}_${timeframe}`).split("_");
          const prevCandles = buildEducationalCandles(prevSym || symbol, prevTf || timeframe, tf.candleCount);
          const nextCandles = buildEducationalCandles(symbol, timeframe, tf.candleCount);

          const padX = 16;
          const plotW = w - padX - 46;
          const candleTop = 26;
          const candleH = h - 98;
          const all = [...prevCandles, ...nextCandles];
          const low = Math.min(...all.map((v) => v.lo)) - 3;
          const high = Math.max(...all.map((v) => v.hi)) + 3;
          const toY = (v: number) => candleTop + (high - v) / (high - low) * candleH;
          const volBase = h - 18;
          const volMaxH = 38;
          const slot = plotW / tf.candleCount;
          const barW = Math.max(2.5, Math.min(14, slot * 0.62));
          const emaPts: Array<{ x: number; y: number }> = [];
          let emaValue: number | null = null;

          ctx.font = "11px Pretendard, sans-serif";
          ctx.fillStyle = "#a5b4c9";
          ctx.textAlign = "left";
          [0, 0.25, 0.5, 0.75, 1].forEach((ratio) => {
            const v = low + ratio * (high - low);
            const y = toY(v);
            ctx.strokeStyle = "rgba(165,180,201,0.13)";
            ctx.beginPath();
            ctx.moveTo(padX, y);
            ctx.lineTo(w - 44, y);
            ctx.stroke();
            ctx.fillText(v.toFixed(0), w - 38, y + 4);
          });

          for (let i = 0; i < tf.candleCount; i += 1) {
            const a = prevCandles[i]!;
            const b = nextCandles[i]!;
            const o = a.o + (b.o - a.o) * t;
            const c = a.c + (b.c - a.c) * t;
            const hi = a.hi + (b.hi - a.hi) * t;
            const lo = a.lo + (b.lo - a.lo) * t;
            const vol = a.vol + (b.vol - a.vol) * t;

            const x = padX + i * slot + (slot - barW) / 2;
            const cx = x + barW / 2;
            const yO = toY(o);
            const yC = toY(c);
            const yHi = toY(hi);
            const yLo = toY(lo);
            const bull = c >= o;

            const vh = Math.min(volMaxH, (vol / 95) * volMaxH);
            ctx.fillStyle = bull ? "rgba(28, 216, 152, 0.22)" : "rgba(157, 168, 185, 0.16)";
            ctx.fillRect(x, volBase - vh, barW, vh);

            ctx.strokeStyle = bull ? "rgba(28, 216, 152, 0.72)" : "rgba(157, 168, 185, 0.58)";
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(cx, yHi);
            ctx.lineTo(cx, yLo);
            ctx.stroke();

            ctx.fillStyle = bull ? "#1cd898" : "#e17b89";
            const by = Math.min(yO, yC);
            const bh = Math.max(2.5, Math.abs(yC - yO));
            ctx.fillRect(x, by, barW, bh);

            emaValue = emaValue === null ? c : (c / 3 + emaValue * 2 / 3);
            emaPts.push({ x: cx, y: toY(emaValue) });
          }

          ctx.strokeStyle = "rgba(120, 169, 255, 0.85)";
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          emaPts.forEach((pt, idx) => {
            const smoothY = pt.y;
            if (idx === 0) ctx.moveTo(pt.x, smoothY);
            else ctx.lineTo(pt.x, smoothY);
          });
          ctx.stroke();

          ctx.fillStyle = "rgba(157,168,185,0.92)";
          ctx.font = "600 12px Pretendard, sans-serif";
          ctx.fillText(
            `교육용 상대값 · EMA 5 · ${tf.candleCount}개 예시 봉`,
            16,
            17,
          );
          ctx.fillStyle = "#a5b4c9";
          ctx.font = "11px Pretendard, sans-serif";
          ctx.fillText("봉 순서 →", 16, h - 3);
          if (t < 1 && !reduced) {
            raf = requestAnimationFrame(draw);
            return;
          }
        }
      }
      if (!isReducedMotion() && performance.now() - animRef.current.startTs < animRef.current.dur + 80) {
        raf = requestAnimationFrame(draw);
      }
    };
    raf = requestAnimationFrame(draw);
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    };
    const stopObserving = observeChartSize(hostRef.current, onResize);
    return () => {
      cancelAnimationFrame(raf);
      stopObserving();
    };
  }, [symbol, timeframe]);

  return (
    <div ref={hostRef} className="canvas-box guided-chart guided-chart-market">
      <canvas
        ref={canvasRef}
        data-testid="ss-v5-stage1-canvas"
        aria-label="시장 및 시간 단위 교육용 캔들 밀도 프리뷰"
      />
    </div>
  );
}

/* ============================================================================
   2. STAGE 2 — 3.8s CHOREOGRAPHED STRATEGY DEMO CANVAS
   ============================================================================ */
export function Stage2ObjectiveDemoCanvas(props: {
  objective: BeginnerPresetId;
  replayNonce: number;
  onStepChange?: (caption: string, pct: number) => void;
}) {
  const { objective, replayNonce, onStepChange } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const startRef = useRef<number>(0);
  const onStepRef = useRef(onStepChange);

  useEffect(() => { onStepRef.current = onStepChange; }, [onStepChange]);

  useEffect(() => {
    startRef.current = performance.now();
  }, [objective, replayNonce]);

  useEffect(() => {
    const dur = 3800;
    let raf = 0;
    let lastStep = -1;
    let reportedComplete = false;
    const draw = (now: number) => {
      const canvas = canvasRef.current;
      const host = hostRef.current;
      const reduced = isReducedMotion();
      const elapsed = reduced ? dur : Math.min(dur, now - startRef.current);
      const progress = Math.max(0, elapsed / dur);
      const stepIdx = Math.min(3, Math.floor(progress * 4));
      const captions: Record<BeginnerPresetId, string[]> = {
        safe: ["추세 확인", "통제된 되돌림", "지지 확인 후 진입 가정", "지지 이탈 시 무효화"],
        balanced: ["추세 구조 확인", "되돌림 구간 관찰", "반응 확인 후 진입 가정", "구조 이탈 시 무효화"],
        aggressive: ["가격 압축 관찰", "돌파 구간 형성", "거래량 동반 돌파 가정", "재진입 실패 시 무효화"],
      };
      if (stepIdx !== lastStep || (progress >= 1 && !reportedComplete)) {
        lastStep = stepIdx;
        reportedComplete = progress >= 1;
        onStepRef.current?.(`${stepIdx + 1}/4 · ${captions[objective][stepIdx]}`, Math.round(progress * 100));
      }

      if (canvas && host) {
        const cw = Math.max(280, host.clientWidth || 520);
        const ch = Math.max(180, host.clientHeight || 286);
        const res = prepCanvas(canvas, cw, ch);
        if (res) {
          const { ctx, w, h } = res;
          ctx.clearRect(0, 0, w, h);
          ctx.strokeStyle = "rgba(255,255,255,0.05)";
          ctx.lineWidth = 1;
          [0.2, 0.45, 0.7, 0.88].forEach((r) => {
            const gy = Math.round(h * r) + 0.5;
            ctx.beginPath();
            ctx.moveTo(16, gy);
            ctx.lineTo(w - 16, gy);
            ctx.stroke();
          });

          const N = 22;
          const visibleCount = reduced ? N : Math.max(1, Math.min(N, Math.floor(progress * N * 1.15) + 1));
          const padX = 24;
          const slot = (w - padX * 2) / N;
          const barW = Math.max(6, slot * 0.56);

          const seriesMap: Record<BeginnerPresetId, number[][]> = {
            safe: [
              [30,36],[35,41],[39,44],[42,40],[39,46],[45,51],[49,47],[47,53],[52,58],[56,52],
              [51,48],[47,51],[50,56],[55,61],[59,64],[62,58],[57,63],[62,68],[66,72],[70,67],[66,73],[72,78],
            ],
            balanced: [
              [26,33],[32,40],[39,47],[46,55],[54,62],[61,56],[55,49],[48,43],[42,41],[41,46],
              [45,52],[51,59],[58,66],[64,60],[59,54],[53,51],[51,58],[57,65],[64,71],[70,66],[65,73],[72,79],
            ],
            aggressive: [
              [44,47],[46,43],[43,46],[45,42],[42,46],[45,44],[44,47],[46,43],[44,48],[47,45],
              [46,58],[57,69],[67,59],[58,52],[52,66],[65,77],[75,64],[63,56],[57,72],[71,83],[80,70],[69,84],
            ],
          };
          const series = seriesMap[objective] ?? seriesMap.balanced;
          const toY = (v: number) => h - 32 - ((v - 10) / 85) * (h - 62);

          if (objective === "safe" && progress > 0.28) {
            const alpha = Math.min(1, (progress - 0.28) * 3);
            ctx.strokeStyle = `rgba(120,169,255,${0.75 * alpha})`;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(padX, toY(27));
            ctx.lineTo(w - padX, toY(69));
            ctx.stroke();

            if (progress > 0.52) {
              const a2 = Math.min(1, (progress - 0.52) * 3);
              const mddY = toY(36);
              ctx.fillStyle = `rgba(235,102,116,${0.08 * a2})`;
              ctx.fillRect(16, mddY, w - 32, h - 22 - mddY);
              ctx.setLineDash([5, 4]);
              ctx.strokeStyle = `rgba(233,180,86,${0.85 * a2})`;
              ctx.beginPath();
              ctx.moveTo(16, mddY);
              ctx.lineTo(w - 16, mddY);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.fillStyle = `rgba(245,211,145,${a2})`;
              ctx.font = "600 11.5px Pretendard, sans-serif";
              ctx.fillText("과거 하락폭 -15% 필터 경계 (이탈 후보 자동 제외)", 22, mddY + 15);
            }
          } else if (objective === "balanced" && progress > 0.32) {
            const alpha = Math.min(1, (progress - 0.32) * 3);
            const zTop = toY(54);
            const zBot = toY(39);
            ctx.fillStyle = `rgba(28,216,152,${0.14 * alpha})`;
            ctx.fillRect(padX + 6 * slot, zTop, slot * 11, zBot - zTop);
            ctx.strokeStyle = `rgba(28,216,152,${0.55 * alpha})`;
            ctx.setLineDash([4, 3]);
            ctx.strokeRect(padX + 6 * slot, zTop, slot * 11, zBot - zTop);
            ctx.setLineDash([]);
            ctx.fillStyle = `rgba(143,244,207,${alpha})`;
            ctx.font = "600 11.5px Pretendard, sans-serif";
            ctx.fillText("추세 되돌림 반응 구간 (FVG/OB 재테스트)", padX + 6 * slot + 6, zBot + 14);
          } else if (objective === "aggressive" && progress > 0.25) {
            const alpha = Math.min(1, (progress - 0.25) * 3);
            const bTop = toY(49);
            const bBot = toY(40);
            ctx.fillStyle = `rgba(120,169,255,${0.13 * alpha})`;
            ctx.fillRect(padX, bTop, slot * 10, bBot - bTop);
            ctx.strokeStyle = `rgba(120,169,255,${0.65 * alpha})`;
            ctx.setLineDash([4, 3]);
            ctx.strokeRect(padX, bTop, slot * 10, bBot - bTop);
            ctx.setLineDash([]);
            ctx.fillStyle = `rgba(190,214,255,${alpha})`;
            ctx.font = "600 11.5px Pretendard, sans-serif";
            ctx.fillText("단기 압축 박스권 → 거래량 동반 돌파 시험", padX + 4, bTop - 7);
          }

          for (let i = 0; i < visibleCount; i += 1) {
            const [o, c] = series[i]!;
            const x = padX + i * slot + (slot - barW) / 2;
            const yO = toY(o);
            const yC = toY(c);
            const bull = c >= o;
            const color = bull ? "#1cd898" : "#eb6674";
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(x + barW / 2, Math.min(yO, yC) - 6);
            ctx.lineTo(x + barW / 2, Math.max(yO, yC) + 6);
            ctx.stroke();
            ctx.fillStyle = color;
            ctx.fillRect(x, Math.min(yO, yC), barW, Math.max(4, Math.abs(yC - yO)));
          }

          if (objective === "balanced" && progress > 0.65) {
            const rx = padX + 9 * slot + barW / 2;
            const ry = toY(42);
            ctx.strokeStyle = "#1cd898";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(rx, ry, 8 + (reduced ? 0 : Math.sin(now * 0.008) * 2), 0, Math.PI * 2);
            ctx.stroke();
          } else if (objective === "aggressive" && progress > 0.55) {
            const rx = padX + 10 * slot + barW / 2;
            const ry = toY(54);
            ctx.strokeStyle = "#78a9ff";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(rx, ry, 8 + (reduced ? 0 : Math.sin(now * 0.01) * 2), 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }

      if (!reduced && now - startRef.current < dur) {
        raf = requestAnimationFrame(draw);
      }
    };
    raf = requestAnimationFrame(draw);
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    };
    const stopObserving = observeChartSize(hostRef.current, onResize);
    return () => { cancelAnimationFrame(raf); stopObserving(); };
  }, [objective, replayNonce]);

  return (
    <div ref={hostRef} className="canvas-box guided-chart guided-chart-objective">
      <canvas
        ref={canvasRef}
        data-testid="ss-v5-stage2-canvas"
        aria-label="전략 목표 3.8초 교육용 시연"
      />
    </div>
  );
}

/* ============================================================================
   3. STAGE 3 — INTERACTIVE RANGE TIMELINE SCRUBBER CANVAS
   ============================================================================ */
export function Stage3CoverageTimelineCanvas(props: {
  fromDate: string;
  toDate: string;
  onRangeChange: (fromDate: string, toDate: string) => void;
}) {
  const { fromDate, toDate, onRangeChange } = props;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const horizonDays = 365;
  const todayMs = Date.UTC(
    new Date().getUTCFullYear(),
    new Date().getUTCMonth(),
    new Date().getUTCDate(),
  );
  const minMs = todayMs - horizonDays * 86_400_000;

  const dateToPct = (dStr: string, fallback: number): number => {
    const ms = Date.parse(`${dStr}T00:00:00.000Z`);
    if (!Number.isFinite(ms)) return fallback;
    return Math.max(0, Math.min(100, ((ms - minMs) / (todayMs - minMs)) * 100));
  };

  const pctToDate = (pct: number): string => {
    const clamped = Math.max(0, Math.min(100, pct));
    const ms = minMs + (clamped / 100) * (todayMs - minMs);
    return new Date(ms).toISOString().slice(0, 10);
  };

  const [dragPct, setDragPct] = useState<{ start: number; end: number } | null>(null);
  const startPct = dragPct?.start ?? dateToPct(fromDate, 83.6);
  const endPct = dragPct?.end ?? dateToPct(toDate, 100);

  useEffect(() => {
    const draw = () => {
      const canvas = canvasRef.current;
      const host = wrapRef.current;
      if (!canvas || !host) return;
      const cw = Math.max(280, host.clientWidth || 540);
      const ch = Math.max(160, host.clientHeight || 188);
      const res = prepCanvas(canvas, cw, ch);
      if (!res) return;
      const { ctx, w, h } = res;
      ctx.clearRect(0, 0, w, h);

      const inset = 14;
      const span = w - inset * 2;
      const sx = inset + startPct / 100 * span;
      const ex = inset + endPct / 100 * span;
      const top = Math.round(h * 0.23), bottom = Math.round(h * 0.67);
      ctx.fillStyle = "rgba(157,168,185,0.08)";
      ctx.fillRect(inset, top, span, bottom - top);
      ctx.fillStyle = "rgba(28,216,152,0.20)";
      ctx.fillRect(sx, top, Math.max(2, ex - sx), bottom - top);
      ctx.strokeStyle = "#1cd898";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sx, top); ctx.lineTo(sx, bottom);
      ctx.moveTo(ex, top); ctx.lineTo(ex, bottom);
      ctx.stroke();
      ctx.font = "600 12px Pretendard, sans-serif";
      ctx.fillStyle = "#b9c8dc";
      ctx.fillText("선택 기간 · 데이터 보유량 아님", inset, 24);
      ctx.font = "11px Pretendard, sans-serif";
      const ticks = w < 400 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
      ticks.forEach((ratio, idx) => {
        const x = inset + span * ratio;
        ctx.strokeStyle = "rgba(165,180,201,0.25)";
        ctx.beginPath(); ctx.moveTo(x, bottom); ctx.lineTo(x, bottom + 8); ctx.stroke();
        ctx.textAlign = idx === 0 ? "left" : idx === ticks.length - 1 ? "right" : "center";
        ctx.fillText(new Date(minMs + ratio * (todayMs - minMs)).toISOString().slice(0, 7), x, bottom + 24);
      });
      ctx.textAlign = "left";
      ctx.fillText("실제 데이터 범위는 실행 시 확인", inset, h - 10);
    };
    draw();
    return observeChartSize(wrapRef.current, draw);
  }, [startPct, endPct, minMs, todayMs]);

  const startDrag = (which: "start" | "end", clientXInit: number) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    let curStart = startPct;
    let curEnd = endPct;
    const onMove = (ev: PointerEvent) => {
      const pct = Math.max(0, Math.min(100, ((ev.clientX - rect.left - 14) / (rect.width - 28)) * 100));
      if (which === "start") curStart = Math.min(curEnd - 4, pct);
      else curEnd = Math.max(curStart + 4, pct);
      setDragPct({ start: curStart, end: curEnd });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragPct(null);
      onRangeChange(pctToDate(curStart), pctToDate(curEnd));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    const pct0 = Math.max(0, Math.min(100, ((clientXInit - rect.left - 14) / (rect.width - 28)) * 100));
    if (which === "start") curStart = Math.min(curEnd - 4, pct0);
    else curEnd = Math.max(curStart + 4, pct0);
    setDragPct({ start: curStart, end: curEnd });
  };

  const nudge = (which: "start" | "end", key: string) => {
    if (key !== "ArrowLeft" && key !== "ArrowRight") return;
    const delta = key === "ArrowRight" ? 4 : -4;
    if (which === "start") {
      const nextS = Math.max(0, Math.min(endPct - 5, startPct + delta));
      onRangeChange(pctToDate(nextS), toDate);
    } else {
      const nextE = Math.min(100, Math.max(startPct + 5, endPct + delta));
      onRangeChange(fromDate, pctToDate(nextE));
    }
  };

  return (
    <div
      ref={wrapRef}
      className="scrubber-outer canvas-box guided-chart guided-chart-history"
      data-testid="ss-v5-range-scrubber"
      aria-label="과거 기간 선택 타임라인"
    >
      <canvas ref={canvasRef} aria-label="선택 기간 타임라인, 데이터 보유량 아님" />
      <div className="scrubber-handles-layer">
        <button
          type="button"
          className="scrubber-handle"
          style={{ left: `calc(14px + (100% - 28px) * ${startPct / 100})` }}
          aria-label="탐색 시작일 조절 핸들"
          onPointerDown={(e) => {
            e.preventDefault();
            startDrag("start", e.clientX);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              nudge("start", e.key);
            }
          }}
        />
        <button
          type="button"
          className="scrubber-handle"
          style={{ left: `calc(14px + (100% - 28px) * ${endPct / 100})` }}
          aria-label="탐색 종료일 조절 핸들"
          onPointerDown={(e) => {
            e.preventDefault();
            startDrag("end", e.clientX);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              nudge("end", e.key);
            }
          }}
        />
      </div>
    </div>
  );
}

/* ============================================================================
   4. STAGE 4 — DYNAMIC MDD WATERLINE LAB CANVAS
   ============================================================================ */
export function Stage4RiskCostLabCanvas({ maxMddPct }: { maxMddPct: number }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const draw = () => {
      const canvas = canvasRef.current;
      const host = hostRef.current;
      if (!canvas || !host) return;
      const res = prepCanvas(canvas, Math.max(280, host.clientWidth || 500), Math.max(150, host.clientHeight || 164));
      if (!res) return;
      const { ctx, w, h } = res;
      ctx.clearRect(0, 0, w, h);
      const left = 18, right = w - 18, top = Math.round(h * 0.25), bottom = Math.round(h * 0.69);
      const x = (pct: number) => left + (right - left) * pct / 80;
      const cut = x(Math.max(0, Math.min(80, maxMddPct)));
      ctx.fillStyle = "rgba(28,216,152,0.20)";
      ctx.fillRect(left, top, cut - left, bottom - top);
      ctx.fillStyle = "rgba(235,102,116,0.16)";
      ctx.fillRect(cut, top, right - cut, bottom - top);
      ctx.font = "600 12px Pretendard, sans-serif";
      ctx.fillStyle = "#a9e8d1";
      ctx.fillText("통과 범위", left, 25);
      ctx.textAlign = "right";
      ctx.fillStyle = "#f5a6af";
      ctx.fillText("제외 범위", right, 25);
      ctx.textAlign = "left";
      ctx.strokeStyle = "#f5a6af";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cut, top - 5); ctx.lineTo(cut, bottom + 5); ctx.stroke();
      ctx.font = "11px Pretendard, sans-serif";
      ctx.fillStyle = "#a5b4c9";
      [0, 20, 40, 60, 80].forEach((v, i) => {
        const px = x(v);
        ctx.textAlign = i === 0 ? "left" : i === 4 ? "right" : "center";
        ctx.fillText(v + "%", px, bottom + 23);
      });
      ctx.textAlign = "center";
      ctx.fillStyle = "#e2e7f0";
      ctx.fillText("설정 한도 " + maxMddPct + "% · 과거 최대 하락폭", w / 2, h - 9);
    };
    draw();
    return observeChartSize(hostRef.current, draw);
  }, [maxMddPct]);
  return <div ref={hostRef} className="canvas-box guided-chart guided-chart-risk">
    <canvas ref={canvasRef} data-testid="ss-v5-stage4-canvas" aria-label={`연구용 최대 하락폭 한도 ${maxMddPct}퍼센트`} />
  </div>;
}

/* ============================================================================
   5. TERMINAL — 84px MULTI-LAYER RESEARCH ENGINE CORE
   ============================================================================ */
export function ExecutionEngineCoreCanvas({ coreState, activeStage, motionActive }: {
  coreState: string;
  activeStage: number;
  motionActive: boolean;
}) {
  // The orbit is presentation only. Node emphasis follows the authoritative lifecycle.
  const tone = coreState === "error" ? "error" : coreState === "paused" ? "paused" :
    coreState === "completed" ? "complete" : "active";
  return (
    <div className={`engine-core-wrap is-${tone} ${motionActive ? "is-processing" : ""}`} aria-hidden="true">
      <svg data-testid="ss-v5-engine-core" viewBox="0 0 132 132" className="engine-orbit-svg">
        <circle cx="66" cy="66" r="62" className="orbit-boundary" />
        {Array.from({ length: 48 }, (_, i) => {
          const a = i * Math.PI / 24;
          const r = i % 4 === 0 ? 57 : 59;
          return <line key={i} x1={66 + Math.cos(a) * r} y1={66 + Math.sin(a) * r}
            x2={66 + Math.cos(a) * 61} y2={66 + Math.sin(a) * 61} className="orbit-tick" />;
        })}
        <g className="orbit-outer">
          <circle cx="66" cy="66" r="55" className="orbit-track" />
          <path d="M19 37 A55 55 0 0 1 63 11 M113 95 A55 55 0 0 1 69 121" className="orbit-arc" />
          <circle cx="66" cy="11" r="3.5" className="orbit-satellite" />
        </g>
        <g className="orbit-inner">
          <circle cx="66" cy="66" r="39" className="orbit-track" />
          <circle cx="66" cy="66" r="33" className="orbit-dotted" />
          <path d="M40 37 A39 39 0 0 1 91 37 M92 95 A39 39 0 0 1 41 95" className="orbit-inner-arc" />
        </g>
        {Array.from({ length: 6 }, (_, i) => {
          const angle = (i * 60 - 90) * Math.PI / 180;
          return <circle key={i} cx={66 + Math.cos(angle) * 47} cy={66 + Math.sin(angle) * 47}
            r={i === activeStage ? 4.5 : 2.8} className={i === activeStage ? "orbit-node is-current" : "orbit-node"} />;
        })}
        <path d="M66 39 86 66 66 93 46 66Z" className="orbit-crystal" />
        <path d="M66 48 79 66 66 84 53 66Z" className="orbit-crystal-inner" />
        <circle cx="66" cy="66" r="4" className="orbit-satellite" />
      </svg>
    </div>
  );
}

/* ============================================================================
   6. TERMINAL — REAL CANDIDATE SCATTER CANVAS (SAFE/PATTERN SEPARATED)
   ============================================================================ */
export function ExecutionScatterCanvas(props: {
  points: ScatterPointV5[];
  family: V5FamilyBucket;
  maxMddPct: number | null;
  selectedId: string | null;
  motionActive: boolean;
  finalIds?: Set<string>;
  onSelectPoint: (point: ScatterPointV5) => void;
}) {
  const { points, family, maxMddPct, selectedId, motionActive, onSelectPoint, finalIds } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const seenRef = useRef<Map<string, number>>(new Map());
  const finalSeenRef = useRef<Map<string, number>>(new Map());
  const initialized = useRef(false);
  const hitBoxesRef = useRef<Array<{ p: ScatterPointV5; cx: number; cy: number }>>([]);
  const [hovered, setHovered] = useState<{
    point: ScatterPointV5;
    left: number;
    top: number;
  } | null>(null);

  const filteredPoints = useMemo(() => points.filter((p) => p.fam === family), [points, family]);

  useEffect(() => {
    const now = performance.now();
    const currentIds = new Set(points.map(p => p.id));
    for (const id of seenRef.current.keys()) if (!currentIds.has(id)) seenRef.current.delete(id);
    for (const id of finalSeenRef.current.keys()) if (!finalIds?.has(id)) finalSeenRef.current.delete(id);
    for (const p of points) {
      if (!seenRef.current.has(p.id)) {
        seenRef.current.set(p.id, initialized.current && motionActive ? now : 0);
      }
    }
    for (const id of finalIds ?? []) if (!finalSeenRef.current.has(id)) finalSeenRef.current.set(id, initialized.current ? now : 0);
    initialized.current = true;
  }, [points, motionActive, finalIds]);

  useEffect(() => {
    let raf = 0;
    const draw = (now: number) => {
      const canvas = canvasRef.current;
      const host = hostRef.current;
      let needsMore = false;
      if (canvas && host) {
        const cw = host.clientWidth;
        const ch = Math.max(220, host.clientHeight || 312);
        const res = prepCanvas(canvas, cw, ch);
        if (res) {
          const { ctx, w, h } = res;
          const drawing = drawH26Distribution(ctx, w, h, filteredPoints, selectedId, maxMddPct,
            seenRef.current, now, motionActive && !isReducedMotion(), finalIds, finalSeenRef.current, !isReducedMotion());
          needsMore = drawing.needsMore;
          hitBoxesRef.current = drawing.hitBoxes;

        }
      }
      if (needsMore) raf = requestAnimationFrame(draw);
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    };
    schedule();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (hostRef.current) resize?.observe(hostRef.current);
    return () => {
      resize?.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [filteredPoints, maxMddPct, motionActive, selectedId, finalIds]);

  const pickAt = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    let best: ScatterPointV5 | null = null;
    let bestD = 16;
    for (const box of hitBoxesRef.current) {
      const d = Math.hypot(mx - box.cx, my - box.cy);
      if (d < bestD) {
        bestD = d;
        best = box.p;
      }
    }
    return best ? { point: best, mx, my, rectW: rect.width } : null;
  };

  return (
    <div ref={hostRef} className="canvas-box terminal-scatter-chart">
      <canvas
        ref={canvasRef}
        data-testid="ss-v5-scatter-canvas"
        aria-label="실시간 후보 하락폭 대비 순수익률 분포"
        style={{ cursor: hovered ? "pointer" : "default" }}
        onMouseMove={(e) => {
          const hit = pickAt(e.clientX, e.clientY);
          if (!hit) {
            setHovered(null);
            return;
          }
          setHovered({
            point: hit.point,
            left: Math.min(Math.max(12, hit.rectW - 245), Math.max(12, hit.mx + 12)),
            top: Math.max(10, hit.my - 54),
          });
        }}
        onMouseLeave={() => setHovered(null)}
        onClick={(e) => {
          const hit = pickAt(e.clientX, e.clientY);
          if (hit) onSelectPoint(hit.point);
        }}
      />
      {hovered ? (
        <div
          className="scatter-tooltip tnum"
          style={{ left: hovered.left, top: hovered.top }}
          role="status"
        >
          <strong>
            {hovered.point.name} ({hovered.point.pass ? "1차 통과" : "탈락"})
          </strong>
          <div style={{ marginTop: 3, fontSize: 12.5, color: "var(--ss-ink-2)" }}>
            순수익{" "}
            <strong style={{ color: "var(--ss-brand)" }}>
              {hovered.point.netReturn >= 0 ? "+" : ""}
              {(hovered.point.netReturn * 100).toFixed(2)}%
            </strong>
            {" · "}MDD {(hovered.point.mdd * 100).toFixed(2)}%
            {hovered.point.trades != null ? ` · ${hovered.point.trades}회` : ""}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ============================================================================
   7. TERMINAL — REAL THROUGHPUT & PASS TREND CANVAS
   ============================================================================ */
export function ExecutionThroughputCanvas(props: {
  series: ThroughputPointV5[];
}) {
  const { series } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const draw = () => {
      const canvas = canvasRef.current;
      const host = hostRef.current;
      if (!canvas || !host) return;
      const cw = Math.max(260, host.clientWidth || 400);
      const ch = Math.max(100, host.clientHeight || 108);
      const res = prepCanvas(canvas, cw, ch);
      if (!res) return;
      const { ctx, w, h } = res;
      ctx.clearRect(0, 0, w, h);

      if (series.length === 0) {
        ctx.fillStyle = "#8490a4";
        ctx.font = "12px Pretendard, sans-serif";
        ctx.fillText("실제 평가 이벤트 도착 시 누적 추이를 표시합니다.", 16, h / 2 + 4);
        return;
      }

      const maxE = Math.max(5, ...series.map((d) => d.evaluated));
      const padL = 36;
      const padR = 14;
      const padT = 14;
      const padB = 22;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;
      const getX = (idx: number) =>
        series.length === 1
          ? padL + plotW / 2
          : padL + (idx / (series.length - 1)) * plotW;
      const getY = (val: number) => padT + plotH - (val / maxE) * plotH;

      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, padT + plotH);
      ctx.lineTo(w - padR, padT + plotH);
      ctx.stroke();

      // Discrete observations, not interpolated progress between timestamps.
      series.forEach((d, idx) => {
        ctx.fillStyle = "#78a9ff";
        ctx.beginPath();
        ctx.arc(getX(idx), getY(d.evaluated), 3, 0, Math.PI * 2);
        ctx.fill();
        if (d.passed != null) {
          ctx.fillStyle = "#c4cbd4";
          ctx.beginPath();
          ctx.arc(getX(idx), getY(d.passed), 3, 0, Math.PI * 2);
          ctx.fill();
        }
      });

      ctx.fillStyle = "#c1cdd8";
      ctx.font = "12px monospace";
      ctx.fillText(String(maxE), 6, padT + 6);
      ctx.fillText("0", 16, padT + plotH + 3);
      ctx.fillText(series[0]!.timeLabel, padL, h - 6);
      if (series.length > 1) {
        ctx.fillText(series[series.length - 1]!.timeLabel, w - 58, h - 6);
      }
    };
    draw();
    return observeChartSize(hostRef.current, draw);
  }, [series]);

  return (
    <div ref={hostRef} className="canvas-box terminal-throughput-chart">
      <canvas
        ref={canvasRef}
        data-testid="ss-v5-throughput-canvas"
        aria-label="실제 누적 평가 및 통과 추이"
      />
    </div>
  );
}
