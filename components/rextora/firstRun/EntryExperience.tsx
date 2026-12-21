"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Activity, ArrowUpRight, Bot, Calculator, ChartSpline, Flag, Layers, Network, RefreshCw, ShieldCheck, Sparkles, Target, TrendingUp, Workflow, X } from "lucide-react";
import "@/app/entry.css";

function Terrain() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let last = 0, id = 0;
    const frame = (t: number) => {
      if (!motion.matches) id = requestAnimationFrame(frame);
      if (t - last < 47 && last) return;
      last = t;
      const w = el.clientWidth, h = el.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio);
      if (el.width !== Math.round(w*dpr) || el.height !== Math.round(h*dpr)) {
        el.width = Math.round(w*dpr);
        el.height = Math.round(h*dpr);
      }
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.clearRect(0,0,w,h);
      for (let j=0; j<58; j++) {
        const f=j/58;
        ctx.beginPath();
        for (let i=0; i<126; i++) {
          const u=i/125, x=w*(u*1.16-.09+f*.055);
          const v=.57+f*.36-.42*Math.exp(-((u-.62-f*.12)**2)/.021)*(.79+.25*Math.sin(f*4+t*.0008))
            -.15*Math.sin(u*10+f*5+t*.0006)*Math.sin(u*3.14)-.14*Math.exp(-((u-.22)**2)/.01);
          const y=h*(.74*v+.045);
          if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
          if (i%2===0) {
            ctx.fillStyle=`rgba(${f>.6?"110,164,255":"101,246,204"},${.18+.6*Math.sin(u*3.14)})`;
            ctx.fillRect(x,y,1.4,1.4);
          }
        }
        ctx.strokeStyle=`hsla(${162+f*64},88%,67%,${.09+.12*Math.sin(j*.26)**2})`;
        ctx.lineWidth=.9;
        ctx.stroke();
      }
    };
    const restart = () => { cancelAnimationFrame(id); last = 0; frame(performance.now()); };
    const observer = new ResizeObserver(restart);
    observer.observe(el);
    motion.addEventListener("change", restart);
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", restart);
      cancelAnimationFrame(id);
    };
  }, []);
  return <div className="wave" aria-hidden="true">
    <canvas ref={canvas}/>
    <div className="float one"><Activity size={18}/><b>신호 감지</b><small>EMA · 14</small></div>
    <div className="float two"><Workflow size={18}/><b>가설 분기</b><svg width="72" height="24"><path stroke="currentColor" fill="none" strokeWidth="2" d="M1 22L11 18 21 20 31 11 41 16 51 4 61 9 71 2"/></svg></div>
    <div className="float three"><ShieldCheck size={18}/><b>비용 검증</b><small>×2.0</small></div>
  </div>;
}

const stages = [
  ["아이디어","어떤 시장을 연구할까요?","연구 목표를 정리하고 실험 계획을 세우세요.","AI Desk","/ai-desk"],
  ["설계","내 조건으로 다시 쓰기","조건을 조합하고 버전을 저장하세요.","전략 빌더","/strategies?expert=1"],
  ["검증","진입과 청산, 비용까지","수수료와 체결 오차를 반영해 결과를 비교하세요.","백테스트","/backtest"],
  ["리허설","시세를 따라가는 가상 계좌","Paper 모드에서 종목을 골라 양방향 거래를 연습하세요.","Arena","/scalp-arena"],
] as const;

const nodes = [
  [7,48,Target,"목표"],[20,48,Bot,"계획"],[33,48,Network,"가설"],[47,14,TrendingUp,"추세"],
  [47,48,ChartSpline,"반전"],[47,82,Layers,"평균"],[61,48,Calculator,"비용"],[72,48,ShieldCheck,"위험"],
  [84,19,X,"제외"],[84,77,RefreshCw,"재검토"],[95,48,Flag,"보고"],
] as const;

function Preview({stage}: {stage:number}) {
  if (stage === 0) return <div className="graph">
    <svg viewBox="0 0 720 190" preserveAspectRatio="none" aria-hidden="true">
      {[[0,1],[1,2],[2,3],[2,4],[2,5],[3,6],[4,6],[5,6],[6,7],[7,8],[7,9],[8,10],[9,10]].map(([a,b])=>
        <path key={a+"-"+b} className={a<=6?"flow":""} d={`M${nodes[a][0]*7.2} ${nodes[a][1]*1.9} L${nodes[b][0]*7.2} ${nodes[b][1]*1.9}`}/>)}
    </svg>
    {nodes.map(([x,y,Icon,label],i)=><div key={label} style={{left:x+"%",top:y+"%"}} className={i<=6?"node lit":"node"}><Icon size={17}/><small>{label}</small></div>)}
  </div>;
  if (stage === 1) return <article><h3>추세 돌파 · 예시 규칙</h3><p>진입　단기 이동평균이 장기 이동평균을 상향 돌파</p><p>필터　거래량이 최근 평균을 초과</p><p>청산　추세 반전 또는 보호 조건 충족</p></article>;
  return <div className="graph"><svg viewBox="0 0 640 190" preserveAspectRatio="none" role="img" aria-label="설명용 예시 캔들">
    {Array.from({length:48},(_,i)=>{
      const y=90+35*Math.sin(i/4)+20*Math.cos(i/1.9);
      const color=Math.cos(i/4)-Math.sin(i/1.9)>0?"#ff818d":"#5ce7b5";
      return <g key={i} transform={`translate(${10+13*i} ${y})`}><line stroke={color} y1="-19" y2="20"/><rect fill={color} x="-4" y="-10" width="8" height={10+12*Math.abs(Math.sin(i))}/></g>;
    })}
    <path className="flow" d={stage===2?"M0 43H640 M0 127H640":"M0 87H640"}/>
  </svg></div>;
}

export default function EntryExperience() {
  const [stage,setStage] = useState(0);
  const [,title,detail,action,href] = stages[stage];
  // Document navigation intentionally re-evaluates the authenticated root layout.
  return <main className="public-entry"><div className="landing">
    <header>
      <Link href="/" aria-label="Rextora 홈" style={{ display: "inline-flex", alignItems: "center" }}>
        <Image src="/brand/rextora-v2-horizontal.svg" width={145} height={40} unoptimized alt="Rextora"/>
      </Link>
      <nav className="flex navlinks"><a className="ghost" href="#tour">제품 체험</a><a className="ghost" href="/strategy-search">전략 연구</a><a className="ghost" href="/scalp-arena">Arena</a></nav>
      <div className="flex"><a className="ghost" href="/login">로그인</a><a className="primary" href="#tour">둘러보기 <ArrowUpRight size={17}/></a></div>
    </header>
    <section className="hero">
      <Terrain/>
      <div className="lead">
        <div className="eyebrow"><i/> REXTORA &nbsp; / &nbsp; QUANT STUDIO</div>
        <h1>시장의 가설을<br/><span>전략으로.</span></h1>
        <p>한 줄의 아이디어에서 검증 가능한 규칙까지.<br/>AI와 전략을 설계하고, 차트와 모의매매로 직접 확인하세요.</p>
        <div className="flex wrap"><a className="primary big" href="/dashboard">워크스페이스 열기 <ArrowUpRight size={18}/></a><a className="big" href="/ai-desk">AI 연구 체험 <Sparkles size={18}/></a></div>
        <small>워크스페이스는 초대된 계정으로 로그인 후 이용할 수 있습니다.</small>
      </div>
    </section>
    <section id="tour" className="showcase">
      <div className="bar wrap"><div><div className="eyebrow">INTERACTIVE LAB</div><h2>하나의 전략, 연결된 연구 과정</h2></div>
        <div className="tabs">{stages.map(([label],i)=><button key={label} aria-pressed={i===stage} onClick={()=>setStage(i)}>{label}</button>)}</div>
      </div>
      <div className="preview" aria-live="polite"><Preview stage={stage}/><div><small>제품 미리보기 · 예시</small><h3>{title}</h3><p>{detail}</p><a className="primary" href={href}>{action} <ArrowUpRight size={16}/></a></div></div>
    </section>
    <section className="uses">{["차트에서 규칙으로","비용을 견디는가","Arena에서 연습"].map((name,i)=><article key={name}>
      <h3>{name}</h3><p>{stages[i+1][2]}</p><a href={stages[i+1][4]}>{stages[i+1][3]} <ArrowUpRight size={16}/></a>
    </article>)}</section>
    <footer>예시 화면은 실제 시세나 운용 결과가 아닙니다. 과거 또는 가상 결과는 미래 성과를 보장하지 않습니다.</footer>
  </div></main>;
}
