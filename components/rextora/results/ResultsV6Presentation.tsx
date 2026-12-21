"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ResultsMetricValue } from "./ResultsMetricValue";

type Metric = readonly [string, number | null | undefined, (value: number | null | undefined) => string];
export const V6_SERIES_COLORS = ["#69e4be","#91adff","#ffc479","#db9afb","#ff939f","#82deff","#c5df86","#bfb4ff","#f39b72","#86cab4","#ef9acb","#d4c092"];
export function v6Return(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "—" : (value > 0 ? "+" : "") + (value*100).toFixed(2) + "%";
}
export function v6Drawdown(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "—" : (value !== 0 ? "-" : "") + (Math.abs(value)*100).toFixed(2) + "%";
}

/** V6's single moving tab rail, measured against the actual tab labels. */
export function V6TabNavigation<T extends string>({ tabs, active, onSelect }: {
  tabs: readonly { id: T; label: string; section: string }[];
  active: T;
  onSelect: (section: string) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const [rail, setRail] = useState<{ left: number; width: number; top: number } | null>(null);
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    const measure = () => {
      const button = el.querySelector<HTMLElement>("[aria-current]");
      if (button) setRail({ left: button.offsetLeft, width: button.offsetWidth, top: button.offsetTop + button.offsetHeight });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    document.fonts?.ready.then(measure);
    return () => observer?.disconnect();
  }, [active, tabs]);
  return <nav ref={nav} className="v3-res-tabs v3-tabs" data-testid="results-section-nav" aria-label="결과 섹션 바로가기">
    {tabs.map(tab => <button key={tab.id} type="button" className="v3-tab"
      aria-current={active === tab.id ? "location" : undefined}
      onClick={() => onSelect(tab.section)} data-testid={`nav-${tab.section}`}>{tab.label}</button>)}
    {rail && <i className="rx-tab-rail" aria-hidden="true" style={{ left: rail.left, width: rail.width, top: rail.top - 3 }}/>}
  </nav>;
}

/** Direct translation of V6's stats block. Values and formatting belong to the caller. */
export function V6FinancialStats({ metrics, scope }: { metrics: readonly Metric[]; scope: string }) {
  return <dl className="rx-profile">{metrics.map(([label, value, format]) =>
    <div key={label} data-metric={label} data-sign={value == null ? "unknown" : value < 0 ? "negative" : "positive"}>
      <dt>{label}</dt><dd><ResultsMetricValue value={value} scope={scope + ":" + label} format={format}/></dd></div>
  )}</dl>;
}

/** Direct translation of #flow; no inferred qualification counts. */
export function V6QualificationFlow({ stages }: { stages: readonly (readonly [string, number | null | undefined])[] }) {
  return <div className="rx-stages" data-testid="results-context-counts">{stages.map(([label,value]) =>
    <span key={label}>{label}<b>{value == null ? "—" : value.toLocaleString("ko-KR")}</b></span>
  )}</div>;
}

export function V6EmptyAnalysis({ title, children }: { title: string; children?: ReactNode }) {
  return <section className="rx-surface rx-unavailable">
    <h2>{title}</h2>{children}
    <div className="rx-unavailable-plot" role="status">확인 가능한 저장 성과 계열이 없습니다.</div>
  </section>;
}
