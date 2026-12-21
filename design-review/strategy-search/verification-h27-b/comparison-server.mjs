import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

// Local, read-only evidence viewer. It does not serve application data or credentials.
const root = path.resolve('design-review/strategy-search/verification-h27-b');
const pairs = [
  ['준비','h26-0.png','actual-prepare.png'], ['탐색','h26-20.png','actual-explore.png'],
  ['1차 발견','h26-43.png','actual-discovery.png'], ['백테스트','h26-65.png','actual-backtest.png'],
  ['최종 검증','h26-72.png','actual-validation.png'], ['추천 결과 (격리 UI fixture)','h26-79.png','fixture-qualified.png'],
  ['추천 없음 (원본에 대응 상태 없음)','h26-80.png','actual-no-recommendation.png'],
  ['성과 분포','h26-results.png','actual-results.png'], ['결과 표','h26-results.png','actual-results.png'],
  ['모바일','h26-mobile.png','actual-mobile.png'],
];
const html=`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>H26 / H27-B 비교</title>
<style>*{box-sizing:border-box}body{margin:0;background:#0b0d12;color:#edf4ff;font:14px/1.5 system-ui,sans-serif}main{padding:22px}h1{font-size:24px;margin:0 0 8px}select,button,a{font:inherit;color:inherit;background:#1b2431;border:1px solid #354253;border-radius:7px;padding:8px 12px}a{display:inline-block;text-decoration:none}section{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:18px}article{min-width:0;background:#121620;border:1px solid #303a49;border-radius:10px;padding:10px}img,video{display:block;width:100%;height:auto}h2{font-size:16px;margin:0 0 8px}p{color:#a3acbd}header{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.videos{margin-top:26px}@media(max-width:800px){section{grid-template-columns:1fr}}</style>
<main><h1>H26 원본 ↔ H27-B 실제 앱</h1><p>같은 1440×900 캡처 기준. 데모 원본과 실제 앱의 수치는 서로 다릅니다. 격리 재생/fixture는 별도 표시합니다.</p><header><select id="pair"></select><a href="http://127.0.0.1:3111/strategy-search">실제 앱 열기 ↗</a><a href="/geometry.json">치수 측정</a></header>
<section><article><h2>H26 승인 원본 · 시연</h2><img id="ref" alt="H26 원본"></article><article><h2>H27-B · 격리 검증</h2><img id="app" alt="실제 앱"></article></section>
<section class="videos"><article><h2>H26 원본 연속 녹화</h2><video controls src="/h26-reference.webm"></video></article><article><h2>H27-B 실제 작업 녹화</h2><video controls src="/h27b-runtime.webm"></video></article></section></main>
<script>const pairs=${JSON.stringify(pairs)};const sel=document.querySelector('#pair');pairs.forEach((p,i)=>sel.add(new Option(p[0],i)));function update(){let p=pairs[+sel.value];document.querySelector('#ref').src='/'+p[1];document.querySelector('#app').src='/'+p[2]}sel.onchange=update;update()</script></html>`;
const types={'.png':'image/png','.webm':'video/webm','.json':'application/json'};
http.createServer(async(req,res)=>{
  const name=decodeURIComponent(new URL(req.url??'/', 'http://localhost').pathname.slice(1));
  if(!name||name==='comparison') {res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html);return;}
  if(!/^[a-zA-Z0-9_-]+\.(png|webm|json)$/.test(name)) {res.writeHead(404);res.end();return;}
  try {const body=await readFile(path.join(root,name));res.writeHead(200,{'Content-Type':types[path.extname(name)]??'application/octet-stream'});res.end(body);}
  catch {res.writeHead(404);res.end();}
}).listen(3110,'127.0.0.1',()=>console.log('http://127.0.0.1:3110/comparison'));
