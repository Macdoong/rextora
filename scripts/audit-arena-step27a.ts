import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { buildScenarioMarkets, buildVirtualMarkets } from "../src/lib/rextora/scalpArena/virtualMarket";
import type { ArenaSession, ClosedTrade } from "../src/lib/rextora/scalpArena/types";
import { createArenaSession } from "../src/lib/rextora/scalpArena/sessionEngine";

const [snapshot, reports] = process.argv.slice(2);
if (!snapshot || !reports) throw new Error("Supply a read-only session snapshot and evidence directory");
const raw = fs.readFileSync(snapshot);
const session = JSON.parse(raw.toString("utf8")) as ArenaSession;
const scenario = session.practice?.syntheticScenario;
if (session.mode !== "virtual" || !scenario) throw new Error("This audit requires a scenario-based virtual session");
const round = (n: number) => Math.round(n * 1e8) / 1e8;
const quote = (trade: ClosedTrade, kind: "entry" | "exit") => {
  const isEntry = kind === "entry";
  const time = isEntry ? trade.openedAt : trade.closedAt;
  const side = (trade.side === "long") === isEntry ? "ask" : "bid";
  let best = Infinity;
  const candidates: Array<{ secondUtc: string; bid: number; ask: number }> = [];
  for (let t = Math.floor((time - 2000)/1000)*1000; t <= time; t += 1000) {
    const market = (isEntry ? buildScenarioMarkets([trade.symbol], t, session.virtualSeed, scenario, session.startedAt)
      : buildVirtualMarkets([trade.symbol], t, session.virtualSeed))[0]!;
    const delta = Math.abs((isEntry ? trade.entryPrice : trade.exitPrice) - market[side]);
    best = Math.min(best, delta);
    if (delta === 0) candidates.push({ secondUtc: new Date(t).toISOString(), bid: market.bid, ask: market.ask });
  }
  return { generator: isEntry ? "scenario" : "legacy", executableSide: side, minimumAbsolutePriceError: best, exactReconstructionCandidates: candidates };
};
const rows = session.closed.map((t) => {
  const notional = t.notional ?? t.margin*t.leverage;
  const quantity = notional/t.entryPrice;
  const gross = round((t.side === "long" ? 1 : -1)*(t.exitPrice-t.entryPrice)*quantity);
  const net = round(gross-t.exitFee-t.funding);
  return { tradeId:t.id, sessionId:session.id, source: t.practice?.marketSource ?? null, gameplayAtEntry:t.practice?.gameplayMode ?? null,
    symbol:t.symbol, direction:t.side, openedAt:new Date(t.openedAt).toISOString(), closedAt:new Date(t.closedAt).toISOString(), durationMs:t.closedAt-t.openedAt,
    entryPrice:t.entryPrice, exitPrice:t.exitPrice, recordedBidAsk:null, entryReconstruction:quote(t,"entry"), exitReconstruction:quote(t,"exit"),
    recordedQuantity:null, calculatedQuantity:quantity, notional, margin:t.margin, leverage:t.leverage, entryFee:t.entryFee, exitFee:t.exitFee, funding:t.funding,
    recordedGross:t.grossPnl, recalculatedGross:gross, recordedNet:t.netPnl, recalculatedNet:net, netDifference:round(net-t.netPnl), accountNet:round(net-t.entryFee),
    closeReason:t.reason, protectionAtEntry:null, activeLevels:null, triggerPrice:null, recordedQuoteFreshness:null, recordedGeneration:null };
});
const sum = (values:typeof rows) => round(values.reduce((total,t)=>total+t.accountNet,0));
const ownerDigest = crypto.createHash("sha256").update(JSON.stringify({ id:session.id, cash:session.cash, practice:session.practice, positions:session.positions, closed:session.closed })).digest("hex");
const result = { step:"27-A", snapshotSha256:crypto.createHash("sha256").update(raw).digest("hex"), ownerAccountingDigest:ownerDigest, session:session.id,
  contextualSessionPractice:session.practice, currentConfigNotHistorical:{margin:session.orderMargin, leverage:session.leverage, tp:session.tpReturnPct, sl:session.slReturnPct, tpBasis:session.tpBasis, slBasis:session.slBasis},
  startingBalance:session.startingBalance, currentCash:session.cash, openPositions:session.positions.length, uniqueIds:new Set(rows.map(x=>x.tradeId)).size,
  firstTwelve:{net:sum(rows.slice(0,12)), equity:round(session.startingBalance+sum(rows.slice(0,12)))},
  allTrades:{net:sum(rows),equity:round(session.startingBalance+sum(rows)), funding:round(rows.reduce((a,b)=>a+b.funding,0)), fees:round(rows.reduce((a,b)=>a+b.entryFee+b.exitFee,0)),difference:round(session.cash-session.startingBalance-sum(rows))},
  notes:"재계산 호가는 기록된 호가가 아니라 실체결가와 일치하는 결정론적 후보. 과거 보호값·시세 신선도·버전 ID는 저장되지 않았다. 순손익에는 청산수수료·펀딩이 포함되며 계좌 집계에서 진입 수수료를 한 번 감한다.", trades:rows };
fs.mkdirSync(reports,{recursive:true});
fs.writeFileSync(path.join(reports,"step27a-trade-audit.json"),JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify({scenarioEntries:rows.filter(x=>x.entryReconstruction.minimumAbsolutePriceError===0).length,legacyExits:rows.filter(x=>x.exitReconstruction.minimumAbsolutePriceError===0).length,ownerDigest,...result.allTrades,firstTwelve:result.firstTwelve}));

// Pair of disposable normal-runtime sessions with the same original tape inputs,
// but a new ledger, unaffected cash and no copy of the owner's trades or positions.
const disposable = process.argv[4];
if (disposable) {
  if (!/^step27a-aged-(before|after)$/.test(disposable) || !/^usr_[\w-]+$/.test(session.ownerUserId) || session.ownerUserId.includes("__")) throw new Error("Invalid disposable owner key");
  const ownerUserId = `${session.ownerUserId}__${disposable}`;
  const fresh = createArenaSession({ ownerUserId, mode:"virtual",now:session.startedAt,symbols:["BTCUSDT","ETHUSDT"],practice:session.practice });
  fresh.id += `-${disposable}`;
  fresh.virtualSeed = session.virtualSeed;
  const root = path.resolve("data/rextora/scalp-arena", ownerUserId);
  fs.mkdirSync(root,{recursive:false});
  fs.writeFileSync(path.join(root,"virtual.json"),JSON.stringify(fresh),{flag:"wx"});
  console.log(JSON.stringify({disposable, id:fresh.id, positionCount:0, existingOwnerWritten:false}));
}
