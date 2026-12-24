"use client";
import { useEffect, useRef, useState } from "react";
import type { ResearchResultCardView } from "@/components/rextora/strategySearch/types";
import type { DetailedArtifactView } from "@/src/lib/rextora/strategySearch/isolatedDetailedArtifact";
import { ResultsPerformanceChart } from "./ResultsPerformanceChart";

const percent=(n:number)=>(n*100).toFixed(4)+"%";
const money=(n:number|undefined)=>n==null?"미확인":n.toLocaleString("ko-KR",{maximumFractionDigits:6});
const time=(n:number|undefined)=>n==null?"미확인":new Date(n).toISOString();

export function IsolatedDetailedAnalysis({card}:{card:ResearchResultCardView}){
  const identityKey=`${card.sourceResearchJobId}:${card.iteration}:${card.paramsHash}`;
  const [statusByKey,setStatusByKey]=useState<{key:string;state:"idle"|"loading"|"ready"|"error"}>({key:identityKey,state:"idle"});
  const [artifactByKey,setArtifactByKey]=useState<{key:string;artifact:DetailedArtifactView|null}>({key:identityKey,artifact:null});
  const state=statusByKey.key===identityKey?statusByKey.state:"idle";
  const artifact=artifactByKey.key===identityKey?artifactByKey.artifact:null;
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>{
    return ()=>{
      controller.current?.abort();
      controller.current=null;
    };
  },[identityKey]);
  async function load(){
    if(controller.current)return;
    const reqKey=identityKey;
    const c=new AbortController();
    controller.current=c;
    setStatusByKey({key:reqKey,state:"loading"});
    try{
      const response=await fetch(`/api/rextora/strategy-search/${encodeURIComponent(card.sourceResearchJobId)}/detailed-artifact?iteration=${card.iteration}`,{cache:"no-store",signal:c.signal});
      const body=await response.json();
      const a=body.data as DetailedArtifactView|null;
      if(!response.ok||!a||a.version!==1||a.kind!=="isolated-reevaluation"||a.jobId!==card.sourceResearchJobId||a.candidateId!==card.candidateId||a.paramsHash!==card.paramsHash||a.iteration!==card.iteration)throw new Error("unavailable");
      if(!c.signal.aborted){setArtifactByKey({key:reqKey,artifact:a});setStatusByKey({key:reqKey,state:"ready"});}
    }catch{if(!c.signal.aborted)setStatusByKey({key:reqKey,state:"error"});}
    finally{if(controller.current===c)controller.current=null;}
  }
  if(!artifact)return <section className="rx-surface"><p className="rx-series-note">격리 실험용 재평가 기록 · 원본 성과가 아닙니다.</p><button className="rx-isolated-load" type="button" data-testid="isolated-artifact-load" disabled={state==="loading"} onClick={()=>void load()}>{state==="loading"?"기록 확인 중":"격리 재평가 상세 조회"}</button>{state==="error"&&<p role="status">확인 가능한 격리 상세 기록이 없습니다.</p>}</section>;
  const a=artifact;
  const curve={...card,displayAlias:"격리 재평가",miniSeries:a.equity,drawdownSeries:a.drawdown};
  const pnl=a.cumulativeRealizedPnl;
  const pnlCard={...card,displayAlias:"누적 실현 손익",miniSeries:pnl?.map(v=>v.value)??null,drawdownSeries:null};
  return <section className="rx-surface rx-isolated-artifact" data-testid="isolated-artifact-panel">
    <h3>격리 재평가 상세 · 원본과 별도</h3>
    <p className="rx-series-note">{a.reproducibility==="summary-exact-match-engine-unknown"?"저장 요약 값 완전 일치 · 과거 엔진 커밋 미확인":"저장 요약 값 불일치 · 과거 엔진 커밋 미확인"}. 역사적 실행의 정확한 재현을 확정하지 않습니다.</p>
    <div className="rx-metric-comparison"><table><thead><tr><th>지표</th><th>원본</th><th>재평가</th></tr></thead><tbody>
      <tr><th>수익률</th><td>{percent(a.original.totalReturn)}</td><td>{percent(a.reevaluated.totalReturn)}</td></tr>
      <tr><th>최대 낙폭</th><td>{percent(a.original.mdd)}</td><td>{percent(a.reevaluated.mdd)}</td></tr>
      <tr><th>거래 수</th><td>{a.original.trades}</td><td>{a.reevaluated.trades}</td></tr>
      <tr><th>수익 팩터</th><td>{a.original.profitFactor}</td><td>{a.reevaluated.profitFactor}</td></tr>
    </tbody></table></div>
    <p className="rx-series-note">수익 팩터는 거래별 수익률의 이익·손실 합계 기준이며 USDT 손익 비율과 다를 수 있습니다.</p>
    <h4>재평가 자산 및 낙폭 · 관측 순서</h4>
    <p className="rx-series-note">시작 {money(a.equity[0])} USDT · 마지막 관측 {money(a.equity.at(-1))} USDT · 시작값 및 거래 청산 시점 {a.equity.length}개 관측 (캔들별 계열 아님)</p>
    <p className="rx-series-note">재평가 낙폭은 이 청산 후 관측 기준이며 거래 중 평가손익·장중 낙폭은 포함하지 않습니다. 원본 지표의 과거 엔진·관측 기준은 독립 확인되지 않았습니다.</p>
    <ResultsPerformanceChart active={curve} cards={[curve]}/>
    <h4>재평가 누적 실현 손익 (USDT)</h4>
    {pnl&&pnl.length>0?<><p className="rx-series-note">마지막 체결 기준 {money(pnl.at(-1)?.value)} USDT · 거래별 저장 순서</p><ResultsPerformanceChart active={pnlCard} cards={[pnlCard]}/></>:<p>거래별 실현 손익 자료 없음</p>}
    <details><summary>재평가 출처 및 무결성 정보</summary><dl className="rx-facts">
      <div><dt>후보</dt><dd>{a.iteration} / {a.paramsHash}</dd></div>
      <div><dt>기간 (UTC)</dt><dd>{a.from} – {a.to}</dd></div>
      <div><dt>데이터</dt><dd>{a.symbol} · {a.timeframe} · {a.dataVersion} · {a.candleCount}개</dd></div>
      <div><dt>캔들 SHA-256</dt><dd>{a.dataHash}</dd></div>
      <div><dt>평가 해시</dt><dd>{a.evaluationHash}</dd></div>
      <div><dt>엔진</dt><dd>{a.engineCostModel} · 과거 커밋 미확인</dd></div>
      <div><dt>현재 엔진 파일 SHA-256</dt><dd>{a.currentEngineSourceHash}</dd></div>
      <div><dt>재평가 시각</dt><dd>{a.finishedAt}</dd></div>
    </dl></details>
    <details data-testid="isolated-artifact-trades"><summary>시뮬레이션 거래 이력 · {a.trades.length}건</summary>
      <div className="rx-metric-comparison rx-isolated-trade-table"><table><thead><tr><th>방향</th><th>진입 / 청산 (UTC)</th><th>진입 / 청산가</th><th>순손익 USDT</th></tr></thead><tbody>{a.trades.map((trade,i)=><tr key={i}><th>{trade.side}</th><td data-label="진입 / 청산 (UTC)">{time(trade.entryTime)}<br/>{time(trade.exitTime)}</td><td data-label="진입 / 청산가">{money(trade.entryPrice)}<br/>{money(trade.exitPrice)}</td><td data-label="순손익 USDT">{money(trade.netPnlUsdt)}</td></tr>)}</tbody></table></div>
    </details>
  </section>;
}
