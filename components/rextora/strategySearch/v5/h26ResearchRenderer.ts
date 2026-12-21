// Geometry and palette ported from the approved H26 scene/renderResearch functions.
// The original demo clock and generated market data are deliberately not inputs.
export type H26Candidate = { id: string; name: string; ret: number | null; mdd: number | null; pf: number | null; stress: boolean | null; jitter: boolean | null };
export type H26SceneModel = {
  stage: number; prepPhase: number; active: boolean; operation?: string;
  evaluated: number | null; passed: number | null; qualified: number | null;
  candidates: H26Candidate[]; recommended: H26Candidate | null;
  recommendedList?: H26Candidate[];
  series: number[] | null; seriesLabel: string | null; discovery: string | null; discoveryTime?: string | null;
  maxMddPct?: number | null;
};

const C = '#a6b7ce', white = '#edf4ff', blue = '#81aaff', green = '#73e5bd', gold = '#f2c47c';
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const noise = (i: number) => { const v = Math.sin(i * 127.1 + 31.7) * 43758.5453; return v - Math.floor(v); };
const count = (v: number | null) => v == null ? '미확인' : `${v.toLocaleString('ko-KR')}건`;
const pct = (v: number | null) => v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(2)}%`;

function line(x: CanvasRenderingContext2D, pts: number[][], color: string | CanvasGradient, width = 1) {
  x.beginPath(); pts.forEach(([a,b],i) => i ? x.lineTo(a!,b!) : x.moveTo(a!,b!));
  x.strokeStyle = color; x.lineWidth = width; x.stroke();
}
function label(x: CanvasRenderingContext2D, value: string, a: number, b: number, color = C, size = 13) {
  x.fillStyle = color; x.font = `${size}px -apple-system, BlinkMacSystemFont, 'Malgun Gothic', sans-serif`; x.fillText(value, a, b);
}
function rect(x: CanvasRenderingContext2D, a: number, b: number, w: number, h: number, color: string) {
  x.fillStyle = color; x.fillRect(a,b,w,h);
}
function dot(x: CanvasRenderingContext2D, a: number, b: number, r: number, color: string) {
  x.beginPath(); x.arc(a,b,r,0,Math.PI*2); x.fillStyle = color; x.fill();
}
function trace(x: CanvasRenderingContext2D, fn: (u: number) => number[], color: string | CanvasGradient, width = 1, start = 0, end = 1) {
  const pts = []; for (let j=0;j<=70;j++) pts.push(fn(start+(end-start)*j/70));
  line(x,pts,color,width);
}
function halo(x: CanvasRenderingContext2D, a: number, b: number, r: number, color: string) {
  const g=x.createRadialGradient(a,b,0,a,b,r); g.addColorStop(0,color); g.addColorStop(1,'transparent');
  x.fillStyle=g; x.fillRect(a-r,b-r,r*2,r*2);
}

// H26 scene() exploration: 32 parameter ribbons, 70 samples, interference
// contours, flowing tails and a discovery pulse. Geometry is illustrative;
// only a received gate-passed event can trigger the gold pulse.
function exploration(x: CanvasRenderingContext2D, W: number, H: number, s: number, t: number, discoveryAge: number | null, discovery: string | null) {
  const X=(v:number)=>v*W, Y=(v:number)=>v*H, phase=t*1.8;
  for (let i=0;i<32;i++) {
    const seed=noise(i), lane=i/31-.5, dest=noise(i+70)-.5;
    const fn=(u:number) => {
      const envelope=Math.sin(Math.PI*u), spread=.62*(1-.68*Math.exp(-Math.pow((u-.48)/.14,2)));
      const v=.5+lane*spread*(1-u)+dest*.54*u+Math.sin(u*12+i*.43+phase*.45)*.045*envelope;
      return [X(.035+.93*u),Y(v)];
    };
    const g=x.createLinearGradient(0,0,W,0); g.addColorStop(0,'#577fba35'); g.addColorStop(.42,'#8cebd477');
    g.addColorStop(.68,s===2&&discovery&&i%9===0?'#f3c47d99':'#56bcae55');
    g.addColorStop(1,s===2&&discovery&&i%9===0?'#f3c47d88':'#566c8830');
    trace(x,fn,g,i%5===0?1.6:.8);
    const f=(phase*(.35+seed*.5)+seed*7)%1, start=Math.max(0,f-.17);
    const [a,b]=fn(f),[aa,bb]=fn(start);
    const tail=x.createLinearGradient(aa!,bb!,a!,b!); tail.addColorStop(0,'transparent'); tail.addColorStop(1,discovery&&i%9===0?gold:'#94f5d7');
    trace(x,fn,tail,2,start,f); dot(x,a!,b!,1.8,discovery&&i%9===0?gold:'#94f5d7');
  }
  for (let j=0;j<5;j++) {
    const u=.34+j*.075; trace(x,v=>[X(u+Math.sin(v*Math.PI*2+j*.6+phase*.25)*.018),Y(.22+v*.56)],'#7fdbc32b',1);
  }
  if(s===2&&discovery&&discoveryAge!=null&&discoveryAge<1.6) {
    const f=clamp(discoveryAge/1.6),a=X(.89),b=Y(.34);
    halo(x,a,b,65*(.5+f),`rgba(243,196,125,${.38*(1-f)})`);
    for(let j=0;j<3;j++){x.beginPath();x.ellipse(a,b,9+f*40+j*8,5+f*22+j*5,0,0,7);x.strokeStyle=`rgba(243,196,125,${(1-f)*.65})`;x.stroke();}
    label(x,`1차 충족 ${discovery}`,.69*W,.18*H,gold,12);
  }
}

// H26 renderResearch() DATA LAB geometry. The glyphs below are a labeled
// input-transformation schematic, never market OHLC or measured progress.
function preparation(x: CanvasRenderingContext2D, m: H26SceneModel, time: number) {
  const phase=Math.max(0,Math.min(3,m.prepPhase));
  const names=['시장 가격 수집','시간축 재구성','데이터 무결성 검사','분석 입력 구성'];
  label(x,'01 / DATA LAB',28,25,blue,11); label(x,names[phase]!,28,53,white,24);
  const L=32,R=710,T=82,B=267; rect(x,L,T,R-L,B-T,'#0c1521');
  for(let j=0;j<5;j++)line(x,[[L,T+j*46],[R,T+j*46]],'#233347');
  if(phase===0||phase===1) {
    const points: number[][]=[];
    for(let i=0;i<80;i++) {
      const v=.5+Math.sin(i*.14)*.18+Math.sin(i*.49)*.08+noise(i)*.12;
      const a=L+8+i*8.25, base=T+20+v*140;
      const shift=phase===0&&m.active?Math.sin(i*2.3+time*1.4)*18:0, yy=base+shift;
      const color=i%3===0?'#e9a0b7':green;
      line(x,[[a,yy-12],[a,yy+12]],color,1);rect(x,a-2,yy-5,4,10,color);
      points.push([a,base]);
    }
    if(phase===1) line(x,points,'#83b8ff',2);
  } else if(phase===2) {
    for(let i=0;i<160;i++) {
      const a=L+12+i%20*33,b=T+12+Math.floor(i/20)*21;
      const lit=phase===2&&m.operation==='coverage_verified';
      rect(x,a,b,27,15,lit?'#287c70':'#26364a');
      if(lit&&i%11===0)line(x,[[a+8,b+7],[a+12,b+11],[a+19,b+4]],green,1.5);
    }
  } else {
    // H26's four parallel traces, explicitly a processing schematic, not prices.
    for(let k=0;k<4;k++) {
      const yy=T+26+k*43; line(x,[[L,yy],[R,yy]],'#34465a');
      const pts=Array.from({length:80},(_,i)=>[L+8+i*8.25,yy+Math.sin(i*.3+k+(m.active?time*.7:0))*10]);
      line(x,pts,[blue,green,gold,'#b6a5f4'][k]!,2);
    }
  }
  label(x,'입력 변환 개념도 · 실제 가격 아님',32,282,C,10);
  if(m.active) {
    const scan=L+((time*.18)%1)*(R-L);
    const glow=x.createLinearGradient(scan-18,0,scan+18,0);glow.addColorStop(0,'transparent');glow.addColorStop(.5,'#73e5bd44');glow.addColorStop(1,'transparent');
    x.fillStyle=glow;x.fillRect(Math.max(L,scan-18),T,Math.min(36,R-scan+18),B-T);
  }
  rect(x,746,82,224,185,'#152131'); label(x,'현재 처리 단계',764,106,C,14);
  label(x,`0${phase+1} / 04`,764,149,white,34); label(x,names[phase]!,764,181,green,17);
  label(x,`분석 ${count(m.evaluated)}`,764,224,white,18);
  for(let i=0;i<4;i++){const a=32+i*237;rect(x,a,288,219,3,i<=phase?green:'#34465a');label(x,names[i]!,a,309,i<=phase?white:C,14);}
}

function backtest(x: CanvasRenderingContext2D, m: H26SceneModel) {
  label(x,'04 / HISTORICAL REPLAY',28,25,blue,11); label(x,'거래 시뮬레이션',28,53,white,24);
  // Retain H26's chart + right-hand readout composition. A stored series is
  // not OHLC or a trade log, so never draw fabricated candles or B/S markers.
  for(let j=0;j<5;j++)line(x,[[45,86+j*32],[710,86+j*32]],'#243246');
  const series=m.series?.filter(Number.isFinite)??[];
  if(series.length>1) {
    const lo=Math.min(...series),hi=Math.max(...series),span=hi-lo||1;
    line(x,series.map((v,i)=>[45+i/(series.length-1)*665,238-(v-lo)/span*150]),green,2);
    label(x,'저장된 성과 시리즈 · 체결 재현과 별개',45,285,C,13);
  } else label(x,'가격·체결 원본 미제공',45,166,C,16);
  rect(x,770,80,200,190,'#141e2c'); label(x,'평가 집계',790,106,C,13);
  label(x,count(m.evaluated),790,145,white,28); label(x,'저장 후보',790,190,C,12);
  label(x,m.seriesLabel?.slice(0,12)??'미확인',790,221,green,16);
  label(x,'체결 시각·가격은 별도 근거 필요',45,306,C,11);
}

function validation(x: CanvasRenderingContext2D, m: H26SceneModel, t: number) {
  label(x,'05 / EVIDENCE REVIEW',28,25,blue,11); label(x,'후보 전략의 검증 경로',28,53,white,24);
  const xs=[320,470,620,770], labs=['수익 양수','거래 비용','최대 낙폭','강건성'];
  labs.forEach((v,i)=>label(x,v,xs[i]!-30,91,C,16)); label(x,'후보 전략',30,91,C,15); label(x,'검토 결과',870,91,C,15);
  m.candidates.slice(0,6).forEach((v,j)=>{
    const y=119+j*29;
    const checks: Array<boolean|null>=[v.ret==null?null:v.ret>0,v.stress,
      v.mdd==null||m.maxMddPct==null?null:Math.abs(v.mdd)*100<=m.maxMddPct,v.jitter];
    label(x,v.name.slice(0,17),30,y+5,white,15); line(x,[[250,y],[850,y]],'#28394c',2);
    checks.forEach((ok,i)=>{
      const xx=xs[i]!;
      if(ok===true && (i===0 || checks[i-1]===true)) {
        const from=i?xs[i-1]!:250;line(x,[[from,y],[xx,y]],green,2);
        if(m.active){const u=(t*.38+j*.11+i*.07)%1;dot(x,from+(xx-from)*u,y,2.5,'#b2ffe5');}
      }
      dot(x,xx,y,8,'#182638');x.beginPath();x.arc(xx,y,8,0,7);x.strokeStyle=ok===true?green:ok===false?'#d6a276':'#40516a';x.lineWidth=1.5;x.stroke();
      if(ok===true)line(x,[[xx-4,y],[xx-1,y+3],[xx+4,y-4]],green,1.7);
    });
    label(x,`1차 ${v.ret==null?'미확인':'평가됨'}`,870,y+5,C,13);
  });
  if(!m.candidates.length) label(x,'후보별 검증 근거 미확인',30,147,C,15);
  // Moving highlight represents active review, not a fabricated passed check.
  if(m.active) { const px=250+(t%3)/3*720; line(x,[[250,303],[px,303]],blue,3); }
  else line(x,[[250,303],[970,303]],'#29384b',3);
  label(x,'검증 상태 · 확인된 값만 표시',30,310,white,13);
}

function result(x: CanvasRenderingContext2D, m: H26SceneModel, age: number) {
  label(x,'06 / RESEARCH COMPLETE',28,25,blue,11); label(x,'연구 결과 정리',28,53,white,24);
  const e=1-Math.pow(1-clamp(age/.65),3);
  x.save(); x.globalAlpha=.25+.75*e;
  label(x,m.qualified==null?'—':String(m.qualified).padStart(2,'0'),35,181,green,92);
  label(x,'최종 추천 가능',40,216,white,21);
  if(m.qualified===0) { label(x,'NO_RECOMMENDATION',340,143,white,25); label(x,'최종 추천 근거 없음',340,178,C,16); }
  else if(m.qualified!=null&&m.qualified>0&&m.recommended) {
    (m.recommendedList?.length ? m.recommendedList : [m.recommended]).slice(0,2).forEach((v,i)=>{
      const a=340+i*312,y=86+(1-e)*24;rect(x,a,y,295,174,'#142b2c');rect(x,a,y,295*e,3,green);
      label(x,v.name.slice(0,20),a+20,y+35,white,19);label(x,pct(v.ret),a+20,y+85,green,36);
      label(x,`MDD ${pct(v.mdd)} · PF ${v.pf?.toFixed(2)??'—'}`,a+20,y+122,C,15);label(x,'최종 추천 근거 확인',a+20,y+151,green,14);
    });
  } else label(x,'최종 후보 근거 미확인',340,150,C,20);
  x.restore();
}

export function drawH26ResearchScene(x: CanvasRenderingContext2D, w: number, h: number, m: H26SceneModel, time: number, discoveryAge: number | null, resultAge: number) {
  x.clearRect(0,0,w,h);
  // H26 scene() draws the parameter field in CSS pixels, unlike renderResearch(),
  // which uses a fitted 1000 × 320 viewbox. Keep its text and strokes readable
  // on narrow screens instead of scaling the entire field down with the canvas.
  if(m.stage===1||m.stage===2) {
    const bg=x.createRadialGradient(w*.53,h*.48,0,w*.53,h*.48,w*.57);
    bg.addColorStop(0,'#16332f');bg.addColorStop(.55,'#111c27');bg.addColorStop(1,'#0e141e');
    x.fillStyle=bg;x.fillRect(0,0,w,h);
    x.save();x.beginPath();x.rect(0,h*.13,w,h*.75);x.clip();
    exploration(x,w,h,m.stage,time,discoveryAge,m.discovery);x.restore();
    label(x,m.stage===1?'조건 조합 / 매개변수 공간':'후보 평가 / 성과 분류',w*.035,h*.09,'#d5e2ef',12);
    label(x,'조건 입력',w*.035,h*.85,C,11);label(x,'조합 비교',w*.43,h*.85,C,11);
    label(x,m.evaluated!=null && m.evaluated>0 ? `평가 ${count(m.evaluated)}` : m.stage===2 ? `평가 ${count(m.evaluated)}` : '평가 전',w*.79,h*.85,green,11);
    label(x,'파라미터 공간 개념도 · 실제 가격 아님',w*.035,h*.96,C,10);
    return;
  }
  x.save();
  const scale=Math.min(w/1000,h/320); x.translate((w-1000*scale)/2,(h-320*scale)/2); x.scale(scale,scale);
  const bg=x.createRadialGradient(530,153,0,530,153,570);bg.addColorStop(0,'#16332f');bg.addColorStop(.55,'#111c27');bg.addColorStop(1,'#0e141e');
  x.fillStyle=bg;x.fillRect(0,0,1000,320);
  if(m.stage===0) preparation(x,m,time);
  else if(m.stage===3) backtest(x,m);
  else if(m.stage===4) validation(x,m,time);
  else result(x,m,resultAge);
  x.restore();
}
