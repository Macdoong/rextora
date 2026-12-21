(() => {
  const visual=document.getElementById("visual"), canvas=document.createElement("canvas");
  canvas.setAttribute("aria-label","시연 연구 과정 시각화");visual.prepend(canvas);
  const brand=document.querySelector("aside strong");
  brand.innerHTML='<img src="verification-h11/assets/rextora-v2-horizontal.svg" alt="REXTORA" style="width:160px;height:36px;object-fit:contain;object-position:left">';
  const scene=document.getElementById("scene"), failure=document.createElement("option");
  failure.value="86";failure.textContent="연구 실패";scene.append(failure);
  const ctx=canvas.getContext("2d"), reduced=matchMedia("(prefers-reduced-motion: reduce)");
  let previous="",frame=0;
  function draw(now){
    const w=canvas.clientWidth,h=canvas.clientHeight,d=Math.min(devicePixelRatio,2);
    if(canvas.width!==Math.round(w*d)||canvas.height!==Math.round(h*d)){canvas.width=Math.round(w*d);canvas.height=Math.round(h*d)}
    ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,w,h);
    const time=Number(document.getElementById("seek").value), baseKind=visual.dataset.kind;
    const kind=time>=86?"failed":baseKind;
    if(time>=76&&time<77){document.getElementById("status").textContent="발견 시연 완료 · 다른 장면 선택";visual.classList.remove("live")}
    if(time>=82){for(const row of document.querySelectorAll(".event")) if(row.querySelector("b")?.textContent.includes("최종 검증 통과")) row.remove()}
    if(kind==="failed"){document.getElementById("title").textContent="연구를 완료하지 못했습니다";document.getElementById("description").textContent="별도 실패 시나리오 · 원인 확인 필요";document.getElementById("status").textContent="시연 실패"}
    if(kind!==previous){document.querySelectorAll(".metric").forEach(x=>x.classList.remove("highlight","final-hit"));if(kind==="pass")document.querySelectorAll(".metric")[1].classList.add("highlight");if(kind==="final")document.querySelectorAll(".metric")[3].classList.add("final-hit");previous=kind}
    const middle=h*.39, phase=reduced.matches?0:now/1000;
    for(let j=0;j<3;j++){ctx.strokeStyle="#273e46";ctx.beginPath();ctx.moveTo(w*.06,middle+(j-1)*38);ctx.lineTo(w*.94,middle+(j-1)*38);ctx.stroke()}
    for(let i=0;i<24;i++){const x=w*.08+i*w*.034,y=middle+Math.sin(i*.47)*27+Math.cos(i*.18)*13;ctx.globalAlpha=visual.classList.contains("live")?.5+.4*Math.sin(phase*1.2+i*.2)**2:.35;ctx.fillStyle=i%3?"#80dcbf":"#c4a989";ctx.fillRect(x,y,Math.max(3,w*.009),Math.max(6,10+(i*7)%18))}
    ctx.globalAlpha=1;const x=w*.52,y=middle;ctx.save();ctx.translate(x,y);ctx.rotate(Math.PI/4);ctx.strokeStyle="#81dcbf";ctx.fillStyle="#173d34";ctx.fillRect(-18,-18,36,36);ctx.strokeRect(-18,-18,36,36);ctx.restore();
    for(let i=0;i<4;i++){const X=w*.66+i*w*.07,Y=middle+(i%2?22:-22);ctx.beginPath();ctx.moveTo(x+25,y);ctx.lineTo(X,Y);ctx.strokeStyle="#416a66";ctx.stroke();ctx.fillStyle=kind==="pass"&&i===2?"#e4c17d":kind==="final"&&i===2?"#aaf5d1":"#648e86";ctx.beginPath();ctx.arc(X,Y,kind==="final"&&i===2?7:4,0,7);ctx.fill()}
    const labels={prepare:"요청 데이터 · 수신 대기",data:"데이터 범위 확인",generate:"후보 조건 생성",compare:"과거 구간 평가",pass:"1차 조건 충족 · 최종 검증 전",final:"최종 근거 확인 · 예시",reject:"기준 미달 · 예시",offline:"연결 확인 필요",failed:"실패 원인 확인",complete:"추천 없음",evaluate:"평가 결과",validation:"검증 근거 확인"};
    ctx.textAlign="center";ctx.font="13px system-ui";ctx.fillStyle="#c6d9df";ctx.fillText(labels[kind]??"서버 기록 대기",w*.5,h*.71);
    frame=requestAnimationFrame(draw);
  }
  frame=requestAnimationFrame(draw);
  window.addEventListener("pagehide",()=>cancelAnimationFrame(frame),{once:true});
})();
