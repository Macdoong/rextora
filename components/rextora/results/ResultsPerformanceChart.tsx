"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ResearchResultCardView } from "@/components/rextora/strategySearch/types";
import { strategyRowKey } from "./researchExplorerUtils";
import { useResultsMotion } from "./useResultsMotion";
import { V6_SERIES_COLORS as COLORS } from "./ResultsV6Presentation";

const L = 64, R = 12, T = 18, B = 32;

// A drawdown series is supplied only for a verified positive-start equity curve.
// Other stored series have unknown units and must not be relabelled as returns.
function isEquity(card: ResearchResultCardView | null | undefined) {
  return Boolean(card?.drawdownSeries?.length && card.miniSeries?.length && card.miniSeries[0]! > 0);
}
function displaySeries(card: ResearchResultCardView | null | undefined): number[] | null {
  const raw = card?.miniSeries;
  if (!raw?.length) return null;
  return isEquity(card) ? raw.map(v => v / raw[0]! - 1) : raw;
}
function hasSeries(card: ResearchResultCardView | null | undefined) {
  return Boolean(card?.miniSeries && card.miniSeries.length > 1 && card.miniSeries.every(Number.isFinite));
}
const metricPercent = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? (value * 100).toFixed(2) + "%" : "미확인";

/** Displays persisted series as stored; their source may be equity, returns or monthly values. */
export function ResultsPerformanceChart({ title, metrics, onDetail, cards, active, compare = false, onSelect, highlight, onHighlight, selectedKeys, onSelectedKeys }: {
  onHighlight?: (id:string|null)=>void;
  title?: string;
  metrics?: React.ReactNode;
  onDetail?: () => void;
  cards: ResearchResultCardView[];
  active: ResearchResultCardView | null | undefined;
  compare?: boolean;
  onSelect?: (id: string) => void;
  highlight?: string | null;
  selectedKeys?: string[];
  onSelectedKeys?: (keys: string[]) => void;
}) {
  const id = useId().replace(/:/g, "");
  const H = compare ? 180 : 220;
  const container = useRef<HTMLElement>(null);
  const [W, setWidth] = useState(760);
  useEffect(() => {
    const el = container.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(220, entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const [localExtra, setExtra] = useState<string[]>([]);
  const extra = selectedKeys ?? localExtra;
  const updateExtra = (next: string[]) => { setExtra(next); onSelectedKeys?.(next); };
  const [cursor, setCursor] = useState<number | null>(null);
  const candidates = compare ? cards : active ? [active] : [];
  const chosen = [active, ...extra.map(k => candidates.find(c => strategyRowKey(c) === k))]
    .filter((c): c is ResearchResultCardView => Boolean(c))
    .filter((c, i, a) => a.findIndex(x => strategyRowKey(x) === strategyRowKey(c)) === i).slice(0, 4);
  const motion = useResultsMotion(displaySeries(active), active?.sourceResearchJobId ?? "", 350);
  const drawdownMotion = useResultsMotion(active?.drawdownSeries ?? null, active?.sourceResearchJobId ?? "", 350);
  const seriesAnchor = chosen.find(hasSeries);
  const equity = isEquity(seriesAnchor);
  const colorOf = (c: ResearchResultCardView) => COLORS[Math.max(0, cards.findIndex(x => strategyRowKey(x) === strategyRowKey(c))) % COLORS.length]!;
  const lines = chosen.filter(c => isEquity(c) === equity && hasSeries(c));
  const hasRisk = lines.some(c => c.drawdownSeries && c.drawdownSeries.length > 1 && c.drawdownSeries.every(Number.isFinite));
  const riskHeight = hasRisk ? (compare ? 80 : 95) : 0;
  const bounds = (() => {
    const values = lines.flatMap(c => c === active && motion?.length === c.miniSeries?.length ? motion ?? [] : displaySeries(c) ?? []);
    const lo = Math.min(...values), hi = Math.max(...values);
    return { lo, hi, span: hi - lo || Math.max(Math.abs(hi) * .01, 1) };
  })();
  const x = (i: number, n: number) => L + i / (n - 1) * (W - L - R);
  const y = (v: number) => T + (bounds.hi - v) / bounds.span * (H - T - B);
  const fmt = (v: number) => equity ? (v*100).toFixed(1)+"%" :
    v.toLocaleString("ko-KR", { maximumFractionDigits: 4, notation: Math.abs(v) >= 100000 ? "compact" : "standard" });
  return <section ref={container} className="rx-performance" data-series-state={lines.length ? lines.length === chosen.length && hasRisk ? "complete" : "partial" : "summary"} aria-label="저장 성과 계열">
    {onDetail && <>
    <header><h3>{title ?? (compare ? "후보 성과 비교" : "대표 후보 성과")}</h3>
      <span>{lines.length ? (equity ? "자산 기준 수익률 · 관측 순서" : "저장 계열 값 · 관측 순서") : "검증된 요약 지표"}</span>
      {onDetail && <button type="button" onClick={onDetail}>전략 상세</button>}
    </header>
    </>}
    {metrics}
    {compare && <div className="rx-chart-legend">{chosen.map((c,i) => <button type="button" key={strategyRowKey(c)}
      aria-pressed="true" disabled={i === 0}
      onClick={() => updateExtra(extra.filter(k => k !== strategyRowKey(c)))}
      onPointerEnter={()=>onHighlight?.(strategyRowKey(c))} onPointerLeave={()=>onHighlight?.(null)}>
      <i style={{ background: colorOf(c) }}/>{c.displayAlias}{!c.miniSeries?.length && " · 계열 없음"}
      {i > 0 && <span aria-hidden="true">×</span>}
    </button>)}<button type="button" onClick={() => updateExtra([])} disabled={!extra.length}>선택 해제</button></div>}
    {compare && chosen.length > 1 && <div className="rx-metric-comparison"><table><thead><tr><th>후보</th><th>수익률</th><th>최대 낙폭</th><th>거래</th></tr></thead><tbody>{chosen.map(c => <tr key={strategyRowKey(c)}><th scope="row"><button type="button" onClick={()=>onSelect?.(strategyRowKey(c))}>{c.displayAlias}</button></th><td>{metricPercent(c.netReturn)}</td><td>{metricPercent(c.maxDrawdown)}</td><td>{c.tradeCount ?? "미확인"}</td></tr>)}</tbody></table></div>}
    {lines.length > 0 && lines.length < chosen.length && <p className="rx-series-note">일부 후보는 저장 계열이 없거나 비교 단위가 달라 요약 지표만 표시합니다.</p>}
    <div className="rx-plot">
    {lines.length ? <>
      <svg viewBox={`0 0 ${W} ${H + riskHeight}`} role="img" aria-label="저장된 계열 및 낙폭 비교"
        onPointerMove={e => {
          const rect = e.currentTarget.getBoundingClientRect();
          const p = (e.clientX - rect.left) / rect.width * W;
          setCursor(Math.max(0, Math.min(1, (p - L) / (W - L - R))));
        }} onPointerLeave={() => setCursor(null)}>
        <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={COLORS[0]} stopOpacity=".25"/><stop offset="1" stopColor={COLORS[0]} stopOpacity=".01"/>
        </linearGradient></defs>
        {Array.from({ length: 5 }, (_, i) => {
          const v = bounds.hi - bounds.span * i / 4, yy = y(v);
          return <g key={i}><line x1={L} x2={W-R} y1={yy} y2={yy} className="rx-grid"/>
            <text x={L-8} y={yy+4} textAnchor="end">{fmt(v)}</text></g>;
        })}
        {lines.map(c => {
          const values = c === active && motion?.length === c.miniSeries?.length ? motion! : displaySeries(c)!;
          const color = colorOf(c);
          const points = values.map((v,i) => `${x(i,values.length)},${y(v)}`).join(" ");
          return <g key={strategyRowKey(c)} opacity={highlight && highlight !== strategyRowKey(c) ? .45 : 1}
            onPointerEnter={()=>onHighlight?.(strategyRowKey(c))} onPointerLeave={()=>onHighlight?.(null)}
            onClick={() => compare && onSelect?.(strategyRowKey(c))} style={{ cursor: compare ? "pointer" : undefined }}>
            {c === chosen[0] && <polygon points={`${L},${H-B} ${points} ${W-R},${H-B}`} fill={`url(#${id})`}/>}
            <polyline points={points} stroke={color} strokeWidth="2.3" vectorEffect="non-scaling-stroke" fill="none"/>
          </g>;
        })}
        {(() => {
          const risks = lines.filter(c => c.drawdownSeries && c.drawdownSeries.length > 1 && c.drawdownSeries.every(Number.isFinite));
          if (!risks.length) return null;
          const minimum = Math.min(0, ...risks.flatMap(c => c.drawdownSeries!));
          const top = H + 22, bottom = H + riskHeight - 24;
          const ry = (v: number) => top + (bottom-top) * v / (minimum || -1);
          return <g>
            <text x={L} y={H+8}>낙폭</text>
            <line x1={L} x2={W-R} y1={top} y2={top} className="rx-grid"/>
            <text x={L-8} y={top+4} textAnchor="end">0%</text>
            <text x={L-8} y={bottom+4} textAnchor="end">{(minimum*100).toFixed(1)}%</text>
            {risks.map(c => {
              const values = c === active && drawdownMotion?.length === c.drawdownSeries?.length ? drawdownMotion! : c.drawdownSeries!;
              return <polyline key={strategyRowKey(c)} points={values.map((v,i)=>`${x(i,values.length)},${ry(v)}`).join(" ")}
                stroke={chosen.length === 1 ? "#ff9297" : colorOf(c)} strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none"/>;
            })}
          </g>;
        })()}
        <text x={L} y={H+riskHeight-5}>시작</text>
        <text x={(L+W-R)/2} y={H+riskHeight-5} textAnchor="middle">관측 순서</text>
        <text x={W-R} y={H+riskHeight-5} textAnchor="end">종료</text>
        {cursor != null && <line x1={L+cursor*(W-L-R)} x2={L+cursor*(W-L-R)} y1={T} y2={H+riskHeight-24} className="rx-crosshair"/>}
      </svg>
      {cursor != null && <output className="rx-chart-readout">{lines.map(c => {
        const a = displaySeries(c)!; return <span key={strategyRowKey(c)}>{c.displayAlias}: {fmt(a[Math.round(cursor*(a.length-1))]!)}</span>;
      })}</output>}
    </> : <div className="rx-unavailable-plot" role="status"><strong>저장된 성과 계열이 없습니다.</strong><span>자산 곡선과 개별 낙폭을 재구성할 관측값이 제공되지 않았습니다. 검증된 요약 지표와 연구 근거는 그대로 확인할 수 있습니다.</span></div>}
    </div>
  </section>;
}
