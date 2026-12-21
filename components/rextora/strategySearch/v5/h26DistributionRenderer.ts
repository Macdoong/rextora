import type { ScatterPointV5 } from "./v5Constants";

// H26 plot(): same inset, palette, grid, point rings, crosshair and label hierarchy.
// Unlike the demo, axis ranges come from observed metrics, not fixed demo limits.
export function drawH26Distribution(x: CanvasRenderingContext2D, w: number, h: number, list: ScatterPointV5[],
  selected: string | null, maxMddPct: number | null, seen: Map<string, number>, now: number, motion: boolean,
  finalIds: Set<string> = new Set(), finalSeen: Map<string, number> = new Map(), allowFinalMotion = false) {
  const l=48,r=w-22,top=62,b=h-48;
  // Keep observed candidates legible when the configured ceiling is far away.
  // An off-plot limit is labeled, not drawn at a false coordinate.
  const riskMax=Math.max(.01, ...list.map(v=>Math.abs(v.mdd))) * 1.1;
  const low=Math.min(0,...list.map(v=>v.netReturn)), high=Math.max(0,...list.map(v=>v.netReturn));
  const pad=Math.max(.0025,(high-low)*.12), min=low-pad,max=high+pad;
  const pos=(v: ScatterPointV5) => [l+(r-l)*Math.abs(v.mdd)/riskMax,b-(b-top)*(v.netReturn-min)/(max-min)];
  const line=(a:number,c:number,d:number,e:number,color:string,width=1) => { x.beginPath();x.moveTo(a,c);x.lineTo(d,e);x.strokeStyle=color;x.lineWidth=width;x.stroke(); };
  const text=(v:string,a:number,c:number,color='#b9c9dd',size=12) => {x.fillStyle=color;x.font=`${size}px -apple-system, BlinkMacSystemFont, sans-serif`;x.fillText(v,a,c);};
  x.clearRect(0,0,w,h); text('위험 대비 순수익률',l,22,'#edf4ff',16);
  if (!list.length) {
    // No numerical axes or limit line without observed data. The host supplies the empty message.
    x.fillStyle='#151e29'; x.fillRect(l,top,r-l,b-top);
    for(let i=0;i<=4;i++) { const yy=b-(b-top)*i/4,xx=l+(r-l)*i/4;
      line(l,yy,r,yy,'#293747'); line(xx,top,xx,b,'#293747'); }
    return {hitBoxes:[],needsMore:false};
  }
  text(`● 1차 ${list.filter(v=>v.pass).length}  ·  평가 ${list.length}`,l,43,'#aabed1',13);
  const g=x.createLinearGradient(l,top,r,b);g.addColorStop(0,'#18382f');g.addColorStop(.55,'#111b29');g.addColorStop(1,'#28202a');
  x.fillStyle=g;x.fillRect(l,top,r-l,b-top);
  for(let i=0;i<=4;i++) {
    const yy=b-(b-top)*i/4,xx=l+(r-l)*i/4;
    line(l,yy,r,yy,'#354253');line(xx,top,xx,b,'#29394a');
    text(`${((min+(max-min)*i/4)*100).toFixed(1)}%`,3,yy+4,'#b9c9dd',11);
    text(`${(riskMax*i/4*100).toFixed(1)}%`,Math.max(l-8,Math.min(r-34,xx-8)),b+18,'#aab8c9',11);
  }
  text('낮은 위험 · 높은 수익',l+8,top+17,'#9ed7c3',11);text('최대 낙폭 |MDD|',l,b+37,'#8490a4',11);
  if(maxMddPct!=null && maxMddPct/100<=riskMax) {const xx=l+(r-l)*(maxMddPct/100)/riskMax;x.setLineDash([5,4]);line(xx,top,xx,b,'#e9b456',1.5);x.setLineDash([]);}
  else if(maxMddPct!=null) text(`MDD 한도 ${maxMddPct.toFixed(1)}% · 범위 밖`,Math.max(l,r-165),56,'#e9b456',10);
  let bestReturn=-Infinity;
  const frontier=[...list].sort((a,b)=>Math.abs(a.mdd)-Math.abs(b.mdd)).filter(v=>{
    if(v.netReturn<=bestReturn)return false;bestReturn=v.netReturn;return true;
  });
  if(frontier.length>1) {const p=frontier.map(pos);for(let i=1;i<p.length;i++)line(p[i-1]![0]!,p[i-1]![1]!,p[i]![0]!,p[i]![1]!,'#7dc8b4',1.5);}
  const hitBoxes: Array<{p:ScatterPointV5;cx:number;cy:number}>=[]; let needsMore=false;
  for(const v of list) {
    const [a,y]=pos(v),cx=a!,cy=y!, final=finalIds.has(v.id), color=final?'#79efc5':v.pass?'#9ab6ed':'#8490a4', radius=final?7:v.pass?5:4;
    hitBoxes.push({p:v,cx,cy});const at=seen.get(v.id)??0,age=at?(now-at)/650:1;
    if(motion&&age>=0&&age<1) {needsMore=true;x.beginPath();x.arc(cx,cy,radius+age*20,0,Math.PI*2);x.strokeStyle=color;x.globalAlpha=1-age;x.stroke();x.globalAlpha=1;}
    x.beginPath();x.arc(cx,cy,radius,0,Math.PI*2);x.fillStyle=color;x.fill();x.strokeStyle='#101722';x.stroke();
    if(final) {
      x.beginPath();x.arc(cx,cy,radius+4,0,Math.PI*2);x.strokeStyle=color;x.stroke();
      const at=finalSeen.get(v.id)??0,age=at?(now-at)/650:1;
      if(allowFinalMotion&&age>=0&&age<1){needsMore=true;x.beginPath();x.arc(cx,cy,radius+8+age*24,0,Math.PI*2);x.globalAlpha=1-age;x.strokeStyle=color;x.stroke();x.globalAlpha=1;}
    }
    if(v.id===selected) {line(l,cy,r,cy,'#9ab6ed66');line(cx,top,cx,b,'#9ab6ed66');x.beginPath();x.arc(cx,cy,radius+4,0,Math.PI*2);x.strokeStyle=color;x.stroke();text(v.name.slice(0,18),Math.min(cx+12,r-100),cy-10,color,12);}
  }
  const chosen=list.find(v=>v.id===selected);
  if(chosen)text(`순수익 ${(chosen.netReturn*100).toFixed(2)}% / 낙폭 ${(Math.abs(chosen.mdd)*100).toFixed(2)}%`,l,56,'#edf4ff',11);
  return {hitBoxes,needsMore};
}
