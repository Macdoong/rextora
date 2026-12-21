import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ResearchStudioScene, resolveH26Stage } from "../components/rextora/strategySearch/v5/ResearchStudioScene";
import { drawH26ResearchScene, type H26SceneModel } from "../components/rextora/strategySearch/v5/h26ResearchRenderer";
import { drawH26Distribution } from "../components/rextora/strategySearch/v5/h26DistributionRenderer";

const base: H26SceneModel = { stage: 0, prepPhase: 0, active: false, evaluated: null, passed: null,
  qualified: null, candidates: [], recommended: null, series: null, seriesLabel: null, discovery: null };
function recordingContext() {
  const labels: string[] = [];
  const positions: Array<{text: string; x: number; y: number}> = [];
  const gradient = { addColorStop: () => {} };
  const context = new Proxy({}, { get: (_, key) => key === "fillText" ? (s: string, x: number, y: number) => { labels.push(s); positions.push({text:s,x,y}); }
    : key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {}, set: () => true });
  return { ctx: context as CanvasRenderingContext2D, labels, positions };
}

describe("H26 production rendering", () => {
  it("uses one observed operation for the stage, never a demo clock", () => {
    expect(resolveH26Stage("running", "loading_history")).toBe(0);
    expect(resolveH26Stage("running", "generating_candidate")).toBe(1);
    expect(resolveH26Stage("running", "backtesting")).toBe(3);
    expect(resolveH26Stage("paused", "checking_costs")).toBe(4);
    expect(resolveH26Stage("running", "persisting_result")).toBe(2);
    expect(resolveH26Stage("completed", "evaluating_candidate")).toBe(5);
    expect(resolveH26Stage("queued", "checking_costs")).toBe(0);
  });
  it("renders a persistent accessible canvas and marks the same stage", () => {
    const html = renderToStaticMarkup(<ResearchStudioScene model={{...base, stage: 3}} status="중지" />);
    expect(html).toContain("<canvas"); expect(html).toContain('data-stage="3"');
    expect(html).toContain('aria-current="step"'); expect(html).toContain("미확인");
  });
  it("renders no recommendation without inventing a winner", () => {
    const {ctx,labels} = recordingContext();
    drawH26ResearchScene(ctx,1000,320,{...base,stage:5,qualified:0},0,null,1);
    expect(labels).toContain("NO_RECOMMENDATION");
  });
  it("renders at most two evidenced final candidates in the H26 result composition", () => {
    const {ctx,labels}=recordingContext();
    const candidate = (id: string) => ({id,name:id,ret:.05,mdd:-.02,pf:1.4,stress:true,jitter:true});
    const list=[candidate("A"),candidate("B"),candidate("C")];
    drawH26ResearchScene(ctx,1000,320,{...base,stage:5,qualified:3,recommended:list[0]!,recommendedList:list},0,null,1);
    expect(labels).toContain("A"); expect(labels).toContain("B"); expect(labels).not.toContain("C");
  });
  it("does not invent candles when only a stored series is available", () => {
    const {ctx,labels} = recordingContext();
    drawH26ResearchScene(ctx,1000,320,{...base,stage:3,series:[1,2,1],seriesLabel:"저장 후보"},0,null,1);
    expect(labels).toContain("저장된 성과 시리즈 · 체결 재현과 별개");
  });
  it("only shows a discovery label for an observed gate event", () => {
    const a=recordingContext(), b=recordingContext();
    drawH26ResearchScene(a.ctx,1000,320,{...base,stage:2,discovery:"후보 #3"},0,.2,1);
    drawH26ResearchScene(b.ctx,1000,320,{...base,stage:2},0,.2,1);
    expect(a.labels).toContain("1차 충족 후보 #3");
    expect(b.labels.some(v=>v.includes("1차 충족"))).toBe(false);
  });
  it("draws the H26 exploration labels in actual narrow canvas pixels", () => {
    const {ctx,positions}=recordingContext();
    drawH26ResearchScene(ctx,330,106,{...base,stage:2,evaluated:12},1,null,1);
    expect(positions).toContainEqual({text:"후보 평가 / 성과 분류",x:330*.035,y:106*.09});
    expect(positions).toContainEqual({text:"평가 12건",x:330*.79,y:106*.85});
  });
  it("keeps an empty distribution empty", () => {
    const {ctx,labels}=recordingContext();
    expect(drawH26Distribution(ctx,400,320,[],null,null,new Map(),0,false).hitBoxes).toEqual([]);
    expect(labels.some(label => label.includes("%"))).toBe(false);
  });
  it("labels an off-scale risk ceiling without stretching the observed range", () => {
    const {ctx,labels}=recordingContext();
    drawH26Distribution(ctx,400,320,[{id:"trial-1",fam:"safe",name:"후보 1",mdd:.02,netReturn:.01,
      grossReturn:null,stressedReturn:null,trades:null,pass:true,source:"trial"}],null,25,new Map(),0,false);
    expect(labels).toContain("MDD 한도 25.0% · 범위 밖");
  });
});
