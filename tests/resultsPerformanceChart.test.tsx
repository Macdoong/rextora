/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { ResultsMetricValue } from "../components/rextora/results/ResultsMetricValue";
import { ResultsPerformanceChart } from "../components/rextora/results/ResultsPerformanceChart";
import type { ResearchResultCardView } from "../components/rextora/strategySearch/types";
import { strategyRowKey } from "../components/rextora/results/researchExplorerUtils";

const card = (id: string, series: number[] | null) => ({
  candidateId: id, paramsHash: id, iteration: Number(id), displayAlias: "전략 " + id,
  miniSeries: series,
}) as ResearchResultCardView;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("Results performance chart", () => {
  it.each([false,true])("interpolates only with motion enabled (reduced=%s)", reduced => {
    vi.stubGlobal("matchMedia",()=>({matches:reduced}));
    const frames:FrameRequestCallback[]=[];
    vi.stubGlobal("requestAnimationFrame",(cb:FrameRequestCallback)=>frames.push(cb));
    const view=(v:number)=>{
      const active=card("1",[100,v,120]);
      return <ResultsPerformanceChart cards={[active]} active={active}
        metrics={<ResultsMetricValue value={v} scope="metric" format={String}/>}/>;
    };
    const {container,rerender}=render(view(100));
    const points=()=>container.querySelector("polyline")!.getAttribute("points");
    const start=points();
    rerender(view(120));
    const metric=screen.getByLabelText("120");
    if (!reduced) {
      act(()=>frames.splice(0).forEach(cb=>cb(performance.now()+70)));
      expect(Number(metric.textContent)).toBeGreaterThan(100);
      expect(Number(metric.textContent)).toBeLessThan(120);
      const middle=points();
      expect(middle).not.toBe(start);
      act(()=>frames.splice(0).forEach(cb=>cb(performance.now()+400)));
      expect(points()).not.toBe(middle);
    }
    expect(frames).toHaveLength(0);
    expect(metric.textContent).toBe("120");
  });
  it("does not invent a curve for missing series", () => {
    const a = card("1", null);
    render(<ResultsPerformanceChart cards={[a]} active={a} />);
    expect(screen.getByText(/저장된 성과 계열이 없습니다/)).toBeTruthy();
  });
  it("shows a selected secondary series even if the primary has no observations", () => {
    const a = card("1", null), b = {...card("2", [100,105,103]), drawdownSeries:[0,0,-.019]};
    const {container}=render(<ResultsPerformanceChart cards={[a,b]} active={a} compare selectedKeys={[strategyRowKey(b)]}/>);
    expect(container.querySelector('[data-series-state="partial"]')).toBeTruthy();
    expect(container.querySelectorAll("polyline")).toHaveLength(2);
    expect(screen.getByText(/일부 후보는 저장 계열/)).toBeTruthy();
  });
  it("adds and removes a real saved series", () => {
    const a = card("1", [100, 105, 103]), b = card("2", [100, 98, 107]);
    const { container, rerender } = render(<ResultsPerformanceChart cards={[a,b]} active={a} compare selectedKeys={[strategyRowKey(b)]}/>);
    expect(container.querySelectorAll("polyline")).toHaveLength(2);
    const onSelectedKeys = vi.fn();
    rerender(<ResultsPerformanceChart cards={[a,b]} active={a} compare selectedKeys={[strategyRowKey(b)]} onSelectedKeys={onSelectedKeys}/>);
    fireEvent.click(screen.getByRole("button", { name: /전략 2/, pressed: true }));
    expect(onSelectedKeys).toHaveBeenCalledWith([]);
    rerender(<ResultsPerformanceChart cards={[a,b]} active={a} compare selectedKeys={[]}/>);
    expect(container.querySelectorAll("polyline")).toHaveLength(1);
  });
});
