"use client";

import { useEffect, useRef } from "react";
import type { ResearchOperationEvent } from "../../../../src/lib/rextora/strategySearch/researchOperations";
import { drawH26ResearchScene, type H26SceneModel } from "./h26ResearchRenderer";

export const H26_STAGES = ["데이터 준비", "조건 조합", "후보 평가", "백테스트", "재무 검증", "결과 정리"];
const titles = ["시장 데이터를 준비합니다", "전략 조건을 조합합니다", "후보 전략을 평가합니다", "과거 거래를 재현합니다", "재무 조건을 검토합니다", "연구 결과를 정리합니다"];
const descriptions = ["가격 구간과 데이터 품질 확인", "지표와 진입·청산 조건 비교", "후보별 결과를 계산하고 선별", "저장된 성과와 체결 근거 확인", "비용과 위험 조건 검토", "발견된 전략의 근거 확인"];

export function resolveH26Stage(status: string, operation?: ResearchOperationEvent["operation"]): number {
  if (status === "completed") return 5;
  if (status === "queued" || status === "created" || !operation) return 0;
  if (["initializing", "loading_history", "history_loaded", "validating_coverage", "coverage_verified"].includes(operation)) return 0;
  if (operation === "generating_candidate") return 1;
  if (operation === "backtesting") return 3;
  if (["checking_financial_conditions", "checking_costs", "checking_robustness"].includes(operation)) return 4;
  // persisting_result is per-candidate persistence, not final qualification.
  return 2;
}

export function ResearchStudioScene({ model, status, operationLabel, contextLabel, elapsed }: { model: H26SceneModel; status: string; operationLabel?: string; contextLabel?: string; elapsed?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(model);
  const discoveryAt = useRef<{ key: string | null; at: number }>({ key: null, at: 0 });
  const resultAt = useRef({ stage: -1, at: 0 });
  const motionTime = useRef({ seconds: 0, last: 0 });
  useEffect(() => {
    const fresh = model.active && model.discoveryTime != null && Date.now()-Date.parse(model.discoveryTime) < 4000;
    const discovery = fresh ? model.discovery : null;
    latest.current = { ...model, discovery };
    if (discoveryAt.current.key !== discovery) discoveryAt.current = { key: discovery, at: performance.now() };
    if (resultAt.current.stage !== model.stage) resultAt.current = { stage: model.stage, at: performance.now() };
    window.dispatchEvent(new Event("h26-scene-update"));
  }, [model]);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0, disposed = false;
    const draw = (now: number) => {
      frame = 0;
      if (disposed) return;
      const motion = motionTime.current;
      // High-refresh displays can request 120+ full canvas redraws per second.
      // Keep every H26 layer and its time-based trajectory, but paint at ~60 Hz.
      if (latest.current.active && !media.matches && motion.last && now-motion.last < 16.1) {
        if (!document.hidden) frame=requestAnimationFrame(draw);
        return;
      }
      if (latest.current.active && !media.matches && motion.last) motion.seconds += Math.min(.05, (now-motion.last)/1000);
      motion.last = latest.current.active && !media.matches ? now : 0;
      const r = el.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
      if (r.width > 0 && r.height > 0) {
        const w = Math.round(r.width*dpr), h = Math.round(r.height*dpr);
        if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
        const ctx = el.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr,0,0,dpr,0,0);
          drawH26ResearchScene(ctx,r.width,r.height,latest.current,media.matches ? 0 : motion.seconds,
            media.matches ? null : (now-discoveryAt.current.at)/1000, media.matches ? 1 : (now-resultAt.current.at)/1000);
        }
      }
      if (!media.matches && !document.hidden && (latest.current.active || now-resultAt.current.at < 700)) frame=requestAnimationFrame(draw);
    };
    const schedule = () => { if (!frame && !disposed && !document.hidden) frame=requestAnimationFrame(draw); };
    const observer = new ResizeObserver(schedule); observer.observe(el);
    window.addEventListener("h26-scene-update", schedule);
    document.addEventListener("visibilitychange", schedule); media.addEventListener("change", schedule);
    schedule();
    return () => { disposed=true; cancelAnimationFrame(frame); observer.disconnect();
      window.removeEventListener("h26-scene-update", schedule); document.removeEventListener("visibilitychange", schedule); media.removeEventListener("change", schedule); };
  }, []);
  const s = Math.max(0,Math.min(5,model.stage));
  return <section className="h26-scene" data-stage={s} data-active={model.active} data-qualified={model.qualified ?? "unknown"}>
    <div className="h26-scene-head"><span>● {status}{contextLabel ? ` · ${contextLabel}` : ""}</span><span>{operationLabel ?? "서버 작업 미확인"}{elapsed ? ` · ${elapsed}` : ""}</span></div>
    <h3>{titles[s]}</h3><p className="h26-scene-desc">{descriptions[s]}</p>
    <canvas ref={canvas} aria-label={`${H26_STAGES[s]} 연구 시각화. 실제 수치는 서버 기록을 참조하세요.`} role="img" />
    <div className="h26-scene-stages">{H26_STAGES.map((name,i)=><span key={name} aria-current={i===s ? "step" : undefined}>{name}</span>)}</div>
    {model.discovery && <span className="sr-only">최근 1차 조건 충족 · {model.discovery} · 최종 추천과 별개</span>}
    <p className="sr-only">분석 {model.evaluated == null ? "미확인" : model.evaluated.toLocaleString("ko-KR") + "건"} · 1차 충족 {model.passed == null ? "미확인" : model.passed.toLocaleString("ko-KR") + "건"}</p>
    <p className="h26-mobile-stage">{H26_STAGES[s]} · {s===5 && model.qualified===0 ? "NO_RECOMMENDATION" : model.operation ?? "작업 미확인"}</p>
  </section>;
}
