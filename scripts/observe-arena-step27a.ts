import fs from "node:fs";
import path from "node:path";
import type { ArenaSession } from "../src/lib/rextora/scalpArena/types";

const [file,output,seconds] = process.argv.slice(2);
if (!file || !output || !/\/[^/]+__step27a-aged-after\/virtual\.json$/.test(path.resolve(file))) throw new Error("Observe only the disposable normal-runtime session");
const save = (target: string, data: unknown) => fs.writeFileSync(target, JSON.stringify(data, null, 2) + "\n");
if (seconds === "--finalize") {
  const completed = JSON.parse(fs.readFileSync(file, "utf8")) as ArenaSession;
  if (completed.status !== "ended" || completed.fixture || completed.closed.length !== 2) throw new Error("Only the ended non-fixture evidence session can be finalized");
  const observed = JSON.parse(fs.readFileSync(output, "utf8")) as { frames: { observedAt: number; revision: number; symbol: string; market?: { last: number; mark: number; bid: number; ask: number; receivedAt: number; source: string; generation: string; candle: { time: number; close: number; volume: number } } }[] };
  const quotes = observed.frames.flatMap((frame) => frame.market ? [{ ...frame.market, observedAt: frame.observedAt, revision: frame.revision }] : []);
  const last = quotes.at(-1)!;
  const first = quotes[0]!;
  save(output, { ...observed, finalSnapshot: { endedAt: completed.endedAt, status: completed.status, cash: completed.cash, positions: completed.positions, closed: completed.closed, results: Object.values(completed.actionResults) },
    coverage: "실제 브라우저로 요청하고 125ms 간격으로 저장 상태를 관측했다. 요청 수신·승인·보호 함수 내부 시각은 별도 영속 이벤트가 아니며 이 자료는 이를 독립적으로 측정했다고 주장하지 않는다. 두 거래 모두 수동 청산으로 보호 발동은 없었다. 관측 종료 후 두 번째 청산 판정은 저장된 최종 상태에서 읽었다." });
  save(path.join(path.dirname(output), "step27a-market-continuity.json"), {
    runtime: "일반 localhost:3000, 로그인된 브라우저, 소유자의 생성 시각·시드만 재사용한 격리 세션", observedSymbol: "BTCUSDT", selectedSymbols: [...new Set(observed.frames.map((frame) => frame.symbol))],
    samples: quotes.length, elapsedSeconds: (last.observedAt - first.observedAt) / 1000, revisionDelta: last.revision - first.revision,
    sources: [...new Set(quotes.map((quote) => quote.source))], generations: [...new Set(quotes.map((quote) => quote.generation))],
    first: first.last, last: last.last, range: [Math.min(...quotes.map((q) => q.last)), Math.max(...quotes.map((q) => q.last))],
    maxAdjacentChangeBps: Math.max(...quotes.slice(1).map((quote, i) => Math.abs(quote.last / quotes[i]!.last - 1) * 10000)),
    maxCandleCloseError: Math.max(...quotes.map((q) => Math.abs(q.last - q.candle.close))), maxMarkLastError: Math.max(...quotes.map((q) => Math.abs(q.mark - q.last))),
    maxObservedQuoteAgeMs: Math.max(...quotes.map((q) => q.observedAt - q.receivedAt)), orderedBidLastAsk: quotes.every((q) => q.bid <= q.last && q.last <= q.ask),
    uniqueLastCandleVolumes: new Set(quotes.map((q) => q.candle.volume)).size, distinctMinuteCandles: new Set(quotes.map((q) => q.candle.time)).size,
    closed: completed.closed.map((trade) => ({ direction: trade.side, holdingMs: trade.closedAt - trade.openedAt, exitReason: trade.reason, entry: trade.entryPrice, exit: trade.exitPrice })),
  });
  process.exit(0);
}
const start = Date.now();
const frames: unknown[] = [];
let previous = -1;
const poll = () => {
  const s = JSON.parse(fs.readFileSync(file,"utf8")) as ArenaSession;
  if (s.revision === previous) return;
  previous = s.revision;
  const market = s.markets.BTCUSDT;
  frames.push({ observedAt:Date.now(), revision:s.revision, sessionId:s.id, seed:s.virtualSeed, startedAt:s.startedAt, practice:s.practice,
    cash:s.cash, status:s.status, symbol:s.selectedSymbol, market:market && { last:market.last,bid:market.bid,ask:market.ask,mark:market.markPrice,receivedAt:market.receivedAt,source:market.source,generation:market.syntheticGeneration,
      candle:market.candles.at(-1) }, positions:s.positions.map(p=>({id:p.id,side:p.side,price:p.entryPrice,openedAt:p.openedAt,sl:p.slPrice,tp:p.tpPrice,breakeven:p.breakevenArmed,trail:p.trailArmed})),
    closed:s.closed.map(c=>({id:c.id,side:c.side,openedAt:c.openedAt,closedAt:c.closedAt,entry:c.entryPrice,exit:c.exitPrice,reason:c.reason,gross:c.grossPnl,net:c.netPnl,entryFee:c.entryFee,exitFee:c.exitFee,funding:c.funding})) });
};
poll();
const timer = setInterval(() => {
  poll();
  if (Date.now()-start > Math.min(220,Number(seconds)||60)*1000) finish();
}, 125);
function finish() {
  clearInterval(timer);
  save(output!,{runtime:"localhost:3000, actual authenticated browser",disposable:true,startedAt:start,completedAt:Date.now(),frames});
  console.log(JSON.stringify({frames:frames.length,output}));
}
process.once("SIGINT",finish);
