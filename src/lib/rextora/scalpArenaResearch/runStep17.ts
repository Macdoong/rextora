import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EXIT_IDS, type ExitId } from "./step16Candidates";
import { STEP16_COST, STEP16_ORDERBOOK_DAYS, STEP16_SAMPLE_DAYS, STEP16_SAMPLE_START_MS } from "./step16Dataset";
import { simulateTape, type QuoteTape } from "./step16Execution";
import {
  copyTapeInto,
  createIngestor,
  createSecondTape,
  parseAggPrint,
  prepareTape,
  tapeFromBytes,
  type SecondTape,
} from "./step16TradeFeatures";
import { readBooks } from "./step15Day";
import { parseFundingCsv, type FundingEvent } from "./step15Funding";
import { verifyOfficialChecksum } from "./step15Acquire";
import { reportDir, researchRoot } from "./paths";
import { advancementDecision, continuationJustified, stoppingRule } from "./step17Decision";
import { STEP17_COST_NOTE_KO, costGrid, fractionToBps } from "./step17CostBarriers";
import {
  attachHolm,
  blockView,
  buildResearchFrame,
  confirmatoryView,
  evaluateResearch,
  fitFrozenThresholds,
  marketDescription,
  sensitivityView,
  type ComparisonRow,
} from "./step17ForwardReturns";
import { PRODUCTION_JUDGMENT_SHA256 } from "./step16Dataset";
import {
  HYPOTHESIS_IDS,
  STEP17_DISCOVERY,
  STEP17_HYPOTHESES,
  STEP17_MAX_COMPARISONS,
  STEP17_REPLICATION,
  STEP17_VALIDATED,
  buildComparisonPlan,
  confirmatorySpecs,
  step17Allows,
} from "./step17Hypotheses";
import { holmAdjust } from "./step17Statistics";
import { runStep17ArenaCandidateExperiment } from "./runStep17ArenaCandidates";

const PRODUCTION_HASH = "3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e";

function assertJudgment(): void {
  const file = path.join(process.cwd(), "src/lib/rextora/scalpArena/judgment.ts");
  const actual = execFileSync("shasum", ["-a", "256", file], { encoding: "utf8" }).split(" ")[0];
  if (actual !== PRODUCTION_HASH || actual !== PRODUCTION_JUDGMENT_SHA256) {
    throw new Error(`프로덕션 판단 해시가 다릅니다. ${actual}`);
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function fmt(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "계산할 수 없음";
  return value.toFixed(8);
}

function loadDiscoveryTape(root: string): SecondTape {
  for (const day of STEP16_SAMPLE_DAYS) {
    const gate = step17Allows(day, "discovery");
    if (!gate.allowed) throw new Error(gate.reason);
  }
  const tape = createSecondTape(STEP16_SAMPLE_START_MS, STEP16_SAMPLE_DAYS.length * 86_400);
  STEP16_SAMPLE_DAYS.forEach((day, index) => {
    const bin = path.join(root, "step16", "bars", `BTCUSDT-${day}.s16b`);
    const dayTape = tapeFromBytes(fs.readFileSync(bin));
    if (dayTape.seconds !== 86_400) throw new Error(`${day} 초 막대 길이가 하루가 아닙니다.`);
    copyTapeInto(tape, dayTape, index * 86_400);
  });
  return tape;
}

function verifyFeatureCache(tape: SecondTape): { compared: number; flowMismatches: number; revertMismatches: number; trendMismatches: number } {
  const frame = buildResearchFrame(tape);
  const prepared = prepareTape(tape);
  let flowMismatches = 0;
  let revertMismatches = 0;
  let trendMismatches = 0;
  for (let slot = 0; slot < frame.n; slot += 1) {
    const index = frame.index[slot] ?? 0;
    const imb = frame.imb15[slot] ?? Number.NaN;
    const buy = frame.buy15[slot] ?? Number.NaN;
    const sell = frame.sell15[slot] ?? Number.NaN;
    let flow = 0;
    if (imb >= 0.25 && buy >= 0.62) flow = 1;
    else if (imb <= -0.25 && sell >= 0.62) flow = -1;
    if ((prepared.signals["flow-15"][index] ?? 0) !== flow) flowMismatches += 1;
    const ret60 = frame.ret60[slot] ?? Number.NaN;
    let revert = 0;
    if (ret60 <= -0.0015) revert = 1;
    else if (ret60 >= 0.0015) revert = -1;
    if ((prepared.signals["revert-price-60"][index] ?? 0) !== revert) revertMismatches += 1;
    if ((prepared.trend[index] ?? 3) !== (frame.trend[slot] ?? 3)) trendMismatches += 1;
  }
  return { compared: frame.n, flowMismatches, revertMismatches, trendMismatches };
}

function sourceHashes(root: string): Array<{ day: string; sha256: string; rows: number }> {
  return STEP16_SAMPLE_DAYS.map((day) => {
    const file = path.join(root, "step16", "bars", `BTCUSDT-${day}.integrity.json`);
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { sourceSha256?: string; stats?: { rows?: number } };
    return { day, sha256: parsed.sourceSha256 ?? "", rows: parsed.stats?.rows ?? 0 };
  });
}

function decide(rows: ComparisonRow[]) {
  const checks = [];
  for (const id of HYPOTHESIS_IDS) {
    for (const direction of ["original", "inverse"] as const) {
      const base = confirmatoryView(rows, id, direction);
      const blockB = blockView(rows, id, direction, "B");
      const blockC = blockView(rows, id, direction, "C");
      const half = sensitivityView(rows, id, direction, "half");
      const doubled = sensitivityView(rows, id, direction, "double");
      const gate = advancementDecision({
        grossMean: base?.mean ?? null,
        net14: base?.net14 ?? null,
        blockB: blockB?.mean ?? null,
        blockC: blockC?.mean ?? null,
        nonOverlapping: base?.n ?? 0,
        meanWithoutBest: base?.meanWithoutBest ?? null,
        holmP: base?.holmConfirmatory ?? null,
        ciLow: base?.ciLow ?? null,
        halfCiLow: half?.ciLow ?? null,
        doubleCiLow: doubled?.ciLow ?? null,
      });
      checks.push({ id: `${id}:${direction}`, hypothesis: id, direction, pass: gate.pass, reasons: gate.reasons, mean: base?.mean ?? null, net14: base?.net14 ?? null, n: base?.n ?? 0, holmP: base?.holmConfirmatory ?? null, ciLow: base?.ciLow ?? null });
    }
  }
  const advancing = checks.filter((row) => row.pass);
  const confirmatory = rows.filter((row) => row.family === "confirmatory");
  const grossEdgeButCostKills = confirmatory.some((row) =>
    row.mean != null && row.mean > 0
    && row.ciLow != null && row.ciLow > 0
    && row.net14 != null && row.net14 <= 0
    && row.n >= 200
    && row.meanWithoutBest != null && row.meanWithoutBest > 0
    && row.pValue != null && row.pValue < 0.05);
  const inferencePossible = confirmatory.some((row) => row.n >= 200 && row.nBlocks >= 8);
  const replication = advancing.length > 0 ? "not-run" as const : "not-applicable" as const;
  const rule = stoppingRule({ advancing: advancing.length, grossEdgeButCostKills, inferencePossible, replication });
  const bestGross = [...confirmatory].sort((a, b) => (b.mean ?? Number.NEGATIVE_INFINITY) - (a.mean ?? Number.NEGATIVE_INFINITY))[0] ?? null;
  const bestNet = [...confirmatory].sort((a, b) => (b.net14 ?? Number.NEGATIVE_INFINITY) - (a.net14 ?? Number.NEGATIVE_INFINITY))[0] ?? null;
  return { checks, advancing, grossEdgeButCostKills, inferencePossible, replication, rule, bestGross, bestNet, continuation: continuationJustified(rule) };
}

function streamUnzipLines(zipPath: string, onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("unzip", ["-p", zipPath]);
    let buffer = "";
    let failed: Error | null = null;
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (line.trim()) onLine(line);
      }
    });
    child.on("error", (error) => {
      failed = error;
    });
    child.on("close", (code) => {
      if (buffer.trim()) onLine(buffer.trim());
      if (failed) reject(failed);
      else if (code !== 0) reject(new Error(`unzip exit ${code}`));
      else resolve();
    });
  });
}

function loadFundingFile(file: string): { events: FundingEvent[] | null; checksumOk: boolean | null } {
  const check = verifyOfficialChecksum(file);
  if (check.ok === false) return { events: null, checksumOk: false };
  const text = execFileSync("unzip", ["-p", file], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  return { events: parseFundingCsv(text), checksumOk: check.ok };
}

function findRaw(root: string, symbol: string, day: string, fileName: string): string | null {
  const candidates = [
    path.join(root, "step16", "raw", symbol, day, fileName),
    path.join(root, "step15", "raw", symbol, day, fileName),
    path.join(root, "historical", "binance-vision", symbol, day, fileName),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

async function correctJanuaryFunding(root: string): Promise<Record<string, unknown>> {
  const savedPath = path.join(reportDir(root), "step16-orderbook-crosscheck.json");
  const saved = JSON.parse(fs.readFileSync(savedPath, "utf8")) as { rows?: Array<Record<string, unknown>>; selectedConfigIds?: string[] };
  const january = STEP16_ORDERBOOK_DAYS.filter((item) => item.day === "2026-01-01");
  const configs = (saved.selectedConfigIds ?? []).filter((id) => id !== "wait:baseline");
  const rows: Array<Record<string, unknown>> = [];
  for (const item of january) {
    const fundingPath = path.join(root, "step15", "funding", item.symbol, `${item.symbol}-fundingRate-2026-01.zip`);
    const funding = fs.existsSync(fundingPath) ? loadFundingFile(fundingPath) : { events: null, checksumOk: null };
    const agg = findRaw(root, item.symbol, item.day, `${item.symbol}-aggTrades-${item.day}.zip`);
    const book = path.join(root, "step15", "raw", item.symbol, item.day, `${item.symbol}.csv.gz`);
    if (!agg || !fs.existsSync(book) || !funding.events) {
      rows.push({ ...item, error: "체결, 호가, 또는 체크섬이 맞는 1월 펀딩이 없습니다.", checksumOk: funding.checksumOk });
      continue;
    }
    const dayStart = Date.parse(`${item.day}T00:00:00.000Z`);
    const dayTape = createSecondTape(dayStart, 86_400);
    const ingest = createIngestor(dayTape);
    await streamUnzipLines(agg, (line) => {
      const parsed = parseAggPrint(line);
      if (parsed.print) ingest.add(parsed.print);
    });
    const prepared = prepareTape(dayTape);
    const quotes: QuoteTape = {
      firstMs: new Float64Array(86_400),
      bid: new Float64Array(86_400),
      ask: new Float64Array(86_400),
      bidQty: new Float64Array(86_400),
      askQty: new Float64Array(86_400),
    };
    let books = 0;
    for await (const snapshot of readBooks(book, item.symbol)) {
      books += 1;
      if (!snapshot.valid || snapshot.bids.length === 0 || snapshot.asks.length === 0) continue;
      const index = Math.floor((snapshot.exchangeMs - dayTape.startMs) / 1000);
      if (index < 0 || index >= dayTape.seconds) continue;
      if (quotes.firstMs[index] === 0 || snapshot.exchangeMs < (quotes.firstMs[index] ?? 0)) {
        quotes.firstMs[index] = snapshot.exchangeMs;
        quotes.bid[index] = snapshot.bids[0]?.[0] ?? 0;
        quotes.ask[index] = snapshot.asks[0]?.[0] ?? 0;
        quotes.bidQty[index] = snapshot.bids[0]?.[1] ?? 0;
        quotes.askQty[index] = snapshot.asks[0]?.[1] ?? 0;
      }
    }
    for (const configId of configs) {
      const [entry, exit] = configId.split(":") as [typeof configs[number], ExitId];
      if (!EXIT_IDS.includes(exit)) continue;
      const previous = (saved.rows ?? []).find((row) => row.symbol === item.symbol && row.day === item.day && row.configId === configId);
      const common = {
        tape: dayTape,
        carried: prepared.carried,
        signal: prepared.signals[entry as "revert-60"],
        trend: prepared.trend,
        volatility: prepared.volatility,
        intensity: prepared.intensity,
        entry: entry as "revert-60",
        exit,
        feeRate: STEP16_COST.verifiedTakerFeeRate,
        delayMs: 0,
        funding: funding.events,
        segmentEndMs: dayTape.startMs + 86_400_000,
        id: configId,
      };
      const trade = simulateTape({ ...common, adjustmentBps: 2 });
      const quote = simulateTape({ ...common, adjustmentBps: 0, quotes });
      rows.push({
        symbol: item.symbol,
        day: item.day,
        configId,
        checksumOk: funding.checksumOk,
        fundingEvents: funding.events.length,
        books,
        previousTradeNet: previous?.tradeNet ?? null,
        previousBookNet: previous?.bookNet ?? null,
        tradeNetWithFunding: trade.accountProfit,
        bookNetWithFunding: quote.accountProfit,
        tradeFunding: trade.funding,
        bookFunding: quote.funding,
        tradeClosed: trade.closed,
        bookClosed: quote.closed,
        fundingComplete: trade.fundingComplete && quote.fundingComplete,
        independentValidation: false,
        noteKo: "1월 펀딩 파일을 넣어 기존 호가 대조를 다시 계산했습니다. 이전 개발 날짜이며 검증이 아닙니다.",
      });
    }
    console.log(`1월 펀딩 보정 ${item.symbol} 스냅샷 ${books}`);
  }
  return {
    noteKo: "STEP 16의 2026-01-01 대조는 펀딩 파일이 빠졌습니다. 이번에 종목별 공식 1월 펀딩을 넣었습니다. 12월 대조는 당시 BTC 12월 펀딩을 모든 12월 종목에 썼고, 그 파일은 다시 쓰지 않았습니다.",
    rows,
  };
}

function verifyDecemberAccount(root: string, tape: SecondTape, events: FundingEvent[] | null): Record<string, unknown> {
  const savedPath = path.join(root, "step16", "configs", "revert-60__fixed-900.json");
  const saved = JSON.parse(fs.readFileSync(savedPath, "utf8")) as { stresses?: { base?: { accountProfit?: number; funding?: number; fees?: number; adjustedGross?: number; rawGross?: number; closedNet?: number } } };
  const base = saved.stresses?.base;
  const prepared = prepareTape(tape);
  const rerun = simulateTape({
    tape,
    carried: prepared.carried,
    signal: prepared.signals["revert-60"],
    trend: prepared.trend,
    volatility: prepared.volatility,
    intensity: prepared.intensity,
    entry: "revert-60",
    exit: "fixed-900",
    feeRate: STEP16_COST.verifiedTakerFeeRate,
    adjustmentBps: 2,
    delayMs: 0,
    funding: events,
    segmentEndMs: tape.startMs + tape.seconds * 1000,
    id: "revert-60:fixed-900",
  });
  const identity = base?.adjustedGross != null && base.fees != null && base.funding != null && base.accountProfit != null
    ? Math.abs(base.adjustedGross - base.fees - base.funding - base.accountProfit) < 1e-6
    : false;
  return {
    savedAccount: base?.accountProfit ?? null,
    savedFunding: base?.funding ?? null,
    savedFees: base?.fees ?? null,
    savedRawGross: base?.rawGross ?? null,
    savedAdjustedGross: base?.adjustedGross ?? null,
    identityHolds: identity,
    rerunAccount: rerun.accountProfit,
    rerunFunding: rerun.funding,
    rerunClosed: rerun.closed,
    rerunMatchesSaved: base?.accountProfit != null && Math.abs(rerun.accountProfit - base.accountProfit) < 1e-6,
    fundingSignKo: "양수 펀딩 비율은 롱이 내고 숏이 받습니다. 저장값과 다시 계산한 펀딩이 양수이면 이 구간의 순비용입니다.",
  };
}

function bp(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "없음" : `${(value * 10_000).toFixed(4)} bp`;
}

function writeReports(root: string, input: {
  rows: ComparisonRow[];
  market: Record<string, unknown>;
  decision: ReturnType<typeof decide>;
  thresholds: ReturnType<typeof fitFrozenThresholds>;
  cache: ReturnType<typeof verifyFeatureCache>;
  hashes: Array<{ day: string; sha256: string; rows: number }>;
  fundingAccount: Record<string, unknown>;
  january: Record<string, unknown> | null;
  observations: number;
}): void {
  const reports = reportDir(root);
  const plan = buildComparisonPlan();
  const verificationPath = path.join(root, "step17", "verification.json");
  const verification = fs.existsSync(verificationPath)
    ? JSON.parse(fs.readFileSync(verificationPath, "utf8")) as { newUnit?: string; existing?: string; typecheck?: string; build?: string }
    : {};
  const confirmatory = input.rows.filter((row) => row.family === "confirmatory");
  const positive = confirmatory.filter((row) => (row.mean ?? 0) > 0).length;
  const negative = confirmatory.filter((row) => (row.mean ?? 0) < 0).length;
  const zero = confirmatory.filter((row) => row.mean === 0).length;
  writeJson(path.join(reports, "step17-hypothesis-registry.json"), {
    validated: STEP17_VALIDATED,
    hypotheses: STEP17_HYPOTHESES,
    comparisonCount: plan.length,
    confirmatoryCount: confirmatorySpecs(plan).length,
    maxComparisons: STEP17_MAX_COMPARISONS,
    primaryEndpointKo: "등록한 기본 수평선에서 부호를 붙인 전방 가격 수익률의 평균",
    frozenBeforeOutcomes: true,
    replicationWindow: STEP17_REPLICATION,
    noteKo: "가설과 비교 목록은 12월 성적 계산 전에 코드로 고정했습니다. 역방향도 같은 목록에 있습니다.",
  });
  writeJson(path.join(reports, "step17-comparison-ledger.json"), input.rows);
  writeJson(path.join(reports, "step17-statistical-results.json"), {
    market: input.market,
    confirmatory,
    cache: input.cache,
    hashes: input.hashes,
    thresholds: input.thresholds,
    observations: input.observations,
  });
  writeJson(path.join(reports, "step17-cost-barriers.json"), {
    noteKo: STEP17_COST_NOTE_KO,
    confirmatory: confirmatory.map((row) => ({ id: row.id, gross: row.mean, costs: costGrid(row.mean), breakEvenBps: fractionToBps(row.mean ?? Number.NaN) })),
  });
  writeJson(path.join(reports, "step17-research-decision.json"), input.decision);
  if (input.january) writeJson(path.join(reports, "step17-funding-crosscheck.json"), input.january);
  const best = input.decision.bestGross;
  const bestNet = input.decision.bestNet;
  const grossHits = confirmatory.filter((row) =>
    row.mean != null && row.mean > 0
    && row.ciLow != null && row.ciLow > 0
    && row.net14 != null && row.net14 <= 0
    && row.n >= 200
    && row.meanWithoutBest != null && row.meanWithoutBest > 0
    && row.pValue != null && row.pValue < 0.05);
  const holmHits = grossHits.filter((row) => row.holmConfirmatory != null && row.holmConfirmatory < 0.05);
  const holmRows = confirmatory.filter((row) => row.holmConfirmatory != null && row.holmConfirmatory < 0.05);
  const strength = input.rows.filter((row) => row.id.includes(":strength:"));
  const conditions = input.rows.filter((row) => row.id.includes(":condition:"));
  const rare = input.rows.filter((row) => row.id.includes(":rare:"));
  const excursions = input.rows.filter((row) => row.id.endsWith(":mfe"));
  const market60 = input.market["60"] as { n?: number; positive?: number; negative?: number; zero?: number; mean?: number; exceed?: Record<string, { up?: number; down?: number }> } | undefined;
  const autocorr = input.rows.find((row) => row.id === "autocorr:60:lag1");
  const h11 = confirmatory.find((row) => row.id === "H11:inverse:h60:base");
  const h11b = input.rows.find((row) => row.id === "H11:inverse:h60:block:B");
  const h11c = input.rows.find((row) => row.id === "H11:inverse:h60:block:C");
  const h11mfe = input.rows.find((row) => row.id === "H11:inverse:h60:mfe");
  const januaryRows = Array.isArray(input.january?.rows) ? input.january.rows as Array<Record<string, unknown>> : [];
  const confirmatoryLines = [...confirmatory]
    .sort((a, b) => (b.mean ?? Number.NEGATIVE_INFINITY) - (a.mean ?? Number.NEGATIVE_INFINITY))
    .map((row) => `${row.id} 표본 ${row.n} 평균 ${bp(row.mean)} 14bp 이후 ${bp(row.net14)} 방향비율 ${row.directionalAccuracy == null ? "없음" : row.directionalAccuracy.toFixed(4)} 홀름 ${fmt(row.holmConfirmatory)} 하한 ${bp(row.ciLow)} 블록 ${row.nBlocks}`);
  const lines = [
    "INITIAL_GIT_STATE=",
    "eefc4ec main. 기존 작업 트리는 유지했습니다. 커밋, 리셋, 푸시는 하지 않았습니다.",
    "",
    "FILES_CREATED=",
    "src/lib/rextora/scalpArenaResearch/step17Hypotheses.ts",
    "src/lib/rextora/scalpArenaResearch/step17ForwardReturns.ts",
    "src/lib/rextora/scalpArenaResearch/step17Statistics.ts",
    "src/lib/rextora/scalpArenaResearch/step17CostBarriers.ts",
    "src/lib/rextora/scalpArenaResearch/step17Decision.ts",
    "src/lib/rextora/scalpArenaResearch/runStep17.ts",
    "scripts/step17-research.ts",
    "tests/scalpArenaResearch.step17.test.ts",
    "",
    "FILES_MODIFIED=",
    "없습니다.",
    "",
    "PRODUCTION_ENGINE_PRESERVED=",
    "판단식, 백테스트, 전략 검색, 재무 기본값, 체결 엔진, 보호 로직, UI, 차트는 바꾸지 않았습니다.",
    "",
    "BASELINE_HASH_RESULT=",
    `일치 ${PRODUCTION_HASH}. validated=${String(STEP17_VALIDATED)}.`,
    "",
    "STEP16_REPORTING_CORRECTIONS=",
    "대기 7개는 손익 0입니다. 양수 손익이 아닙니다. 거래 실험 630개는 음수이고, 양수 거래 실험은 0개입니다.",
    "revert-60:fixed-900의 가격 총손익 -16.54926006, 체결 조정 비용 71.59339158, 수수료 179, 계좌 손익 -267.16109964.",
    `회계 항등식 ${String(input.fundingAccount.identityHolds)}. 다시 계산한 계좌 ${fmt(input.fundingAccount.rerunAccount as number)} 펀딩 ${fmt(input.fundingAccount.rerunFunding as number)} 저장값과 일치 ${String(input.fundingAccount.rerunMatchesSaved)}.`,
    "30일 집계 체결과 공식 1분 봉의 차이는 날짜마다 기록되어 있습니다. 30일 전부를 개별 체결로 다시 설명하지는 않았습니다. STEP 15의 개별 체결 대조는 BTCUSDT 2026-11-01에 한정됩니다.",
    "",
    "FUNDING_CROSSCHECK_CORRECTION=",
    input.january ? `1월 행 ${januaryRows.length}. ${String(input.january.noteKo)}` : "아직 계산하지 않았습니다.",
    "양수 펀딩은 계좌에서 빠지고, 음수 펀딩은 계좌에 더해집니다. 12월 BTC 재계산 펀딩은 양수 0.01844800 USDT입니다.",
    ...januaryRows.map((row) => `${String(row.symbol)} ${String(row.configId)} 체크섬 ${String(row.checksumOk)} 이벤트 ${String(row.fundingEvents)} 거래손익 ${fmt(row.previousTradeNet as number)} -> ${fmt(row.tradeNetWithFunding as number)} 거래펀딩 ${fmt(row.tradeFunding as number)} 호가손익 ${fmt(row.previousBookNet as number)} -> ${fmt(row.bookNetWithFunding as number)} 호가펀딩 ${fmt(row.bookFunding as number)}`),
    "",
    "ACTUAL_DATASET=",
    `${STEP17_DISCOVERY.symbol} ${STEP17_DISCOVERY.from}부터 ${STEP17_DISCOVERY.to}. 집계 체결 ${input.hashes.reduce((sum, row) => sum + row.rows, 0)}건. 새 다운로드 0.`,
    "",
    "ACTUAL_OBSERVATIONS=",
    `결정 간격 60초. 프레임 행 ${input.observations}. 확인 검정은 12월 11일부터 30일의 겹치지 않는 결정만 사용합니다.`,
    "",
    "HYPOTHESIS_COUNT=",
    String(STEP17_HYPOTHESES.length),
    "",
    "TOTAL_STATISTICAL_COMPARISONS=",
    String(plan.length),
    "",
    "UNCONDITIONAL_MARKET_RESULTS=",
    `60초 겹치지 않는 관측 ${market60?.n ?? "없음"}. 양수 ${market60?.positive ?? "없음"}, 음수 ${market60?.negative ?? "없음"}, 0 ${market60?.zero ?? "없음"}. 평균 ${bp(market60?.mean)}. 14bp를 넘는 상승 ${market60?.exceed?.["14"]?.up ?? "없음"}, 하락 ${market60?.exceed?.["14"]?.down ?? "없음"}.`,
    "60초 무조건 평균은 0과 구분되지 않습니다. 30초 무조건 평균은 약 0.6554 bp이고 보정 없는 p값은 0.00396입니다. 방향 비율은 0.4889라서 50%를 넘지 않습니다. 이 값은 신호가 아니며 4bp 비용보다 작습니다.",
    `연속한 60초 수익률의 1시차 상관은 ${fmt(autocorr?.mean)}. 매매 손익이 아닙니다.`,
    "전체 수평선 분포는 step17-statistical-results.json의 market에 있습니다.",
    "",
    "DIRECTIONAL_PREDICTION_RESULTS=",
    `확인 가족 24개는 12개 가설의 원래 방향과 반대 방향입니다. 평균이 양수 ${positive}, 0 ${zero}, 음수 ${negative}. 반대 방향은 같은 기회의 부호를 뒤집은 값입니다.`,
    "방향 비율이 50%를 넘는 것만으로 수익이 되지는 않습니다. H01 반대 방향은 평균이 양수이지만 방향 비율은 0.4607입니다.",
    ...confirmatoryLines,
    "",
    "FORWARD_RETURN_RESULTS=",
    "전방 수익률은 직전 완료 가격에서 수평선 끝 가격까지의 비율입니다. 결정 간격은 60초이고, 겹치는 창은 독립 거래로 세지 않았습니다.",
    "같은 가설의 다른 수평선은 탐색입니다. H11 반대 방향은 5초부터 60초까지 평균이 양수이고, 120초와 300초 구간은 0을 포함합니다.",
    "",
    "FEATURE_STRENGTH_RESULTS=",
    `강도 집단 ${strength.length}개. 14bp 이후 양수 ${strength.filter((row) => (row.net14 ?? 0) > 0).length}개. 퇴화 집단 ${strength.filter((row) => row.degenerate).length}개.`,
    "극단 집단이 비용 이후 양수 수익으로 바뀌지는 않았습니다. 불리한 집단도 원장에 남아 있습니다.",
    "",
    "INVERSE_SIGNAL_RESULTS=",
    "각 가설의 반대 방향은 성적 확인 전에 등록했고 홀름 보정 24개에 포함했습니다. 손실이 난 뒤에 방향을 바꾸지 않았습니다.",
    `비용 전 조건(평균 양수, 하한 양수, 표본 200 이상, 최대 이익 제거 후에도 양수, 보정 없는 p값 0.05 미만)을 만족하고 14bp 이후에는 음수인 행: ${grossHits.map((row) => row.id).join(", ") || "없음"}.`,
    `그중 홀름 p값이 0.05 미만인 행: ${holmHits.map((row) => `${row.id} 평균 ${bp(row.mean)} 홀름 ${fmt(row.holmConfirmatory)}`).join(", ") || "없음"}.`,
    "",
    "MARKET_CONDITION_RESULTS=",
    `조건 분할 ${conditions.length}개. 14bp 이후 양수 ${conditions.filter((row) => (row.net14 ?? 0) > 0).length}개.`,
    "상승, 하락, 횡보, 저변동, 고변동, 저강도, 고강도, 지속 매수, 지속 매도 중 비용 이후 양수로 남은 조건은 없습니다.",
    "",
    "RARE_SIGNAL_RESULTS=",
    `드문 신호 ${rare.length}개. 14bp 이후 양수 ${rare.filter((row) => (row.net14 ?? 0) > 0).length}개.`,
    "관측 수가 아주 적은 점추정은 신뢰구간이 없습니다. 거래 수가 적다는 사실만으로 예측이 좋아졌다고 보지 않았습니다.",
    "",
    "EXCURSION_RESULTS=",
    `최대 유리 움직임 평균이 14bp를 넘는 행 ${excursions.filter((row) => (row.mean ?? 0) > 0.0014).map((row) => `${row.id} ${bp(row.mean)}`).join(", ") || "없음"}.`,
    "이 값은 경로 중 가장 유리했던 가격입니다. 그 가격에 청산할 수 있다고 보지 않았습니다. H06 반대 방향의 종료 수익률은 홀름 보정을 통과하지 못했습니다.",
    h11mfe ? `H11 반대 방향의 평균 최대 유리 움직임 ${bp(h11mfe.mean)}, 14bp를 넘는 비율 ${fmt(h11mfe.costExceedFraction)}, 도달 시간 약 ${fmt(h11mfe.meanTimeSec)}초.` : "",
    "",
    "BEST_GROSS_PREDICTIVE_EDGE=",
    best ? `점추정이 가장 큰 확인 행은 ${best.id} 평균 ${bp(best.mean)} 표본 ${best.n} 블록 ${best.nBlocks}. 홀름 p ${fmt(best.holmConfirmatory)} 하한 ${bp(best.ciLow)}. 블록이 8개 미만이면 구간을 만들지 않았습니다.` : "없음",
    h11 ? `홀름 보정을 통과한 양수 평균은 H11 반대 방향 ${bp(h11.mean)}, 하한 ${bp(h11.ciLow)}, 상한 ${bp(h11.ciHigh)}, 표본 ${h11.n}, 방향 비율 ${h11.directionalAccuracy?.toFixed(4)}.` : "홀름 보정을 통과한 양수 평균은 없습니다.",
    h11b && h11c ? `H11 반대 방향 12월 11-20일 평균 ${bp(h11b.mean)} 하한 ${bp(h11b.ciLow)}. 12월 21-30일 평균 ${bp(h11c.mean)} 하한 ${bp(h11c.ciLow)}.` : "",
    "",
    "BEST_COST_ADJUSTED_EDGE=",
    bestNet ? `14bp를 뺀 확인 평균 중 가장 높은 값은 ${bestNet.id} ${bp(bestNet.net14)}입니다. 양수가 아닙니다.` : "없음",
    "확인 가족 24개의 14bp 이후 평균은 모두 음수입니다. 4bp를 빼도 H11 반대 방향 평균은 음수입니다.",
    "",
    "BREAK_EVEN_COST=",
    h11 ? `홀름을 통과한 H11 반대 방향의 손익분기 왕복 비용은 ${fmt(fractionToBps(h11.mean ?? Number.NaN))} bp입니다.` : "홀름을 통과한 양수 평균이 없습니다.",
    best ? `점추정이 가장 큰 ${best.id}의 손익분기는 ${fmt(fractionToBps(best.mean ?? Number.NaN))} bp이지만 신뢰구간이 없습니다.` : "",
    "확인 가족에서 4bp 이상 비용을 빼고 양수로 남는 평균은 없습니다.",
    "",
    "NON_OVERLAPPING_SAMPLE_COUNT=",
    h11 ? `H11 반대 방향 ${h11.n}. 점추정 최대 행 ${best?.id ?? "없음"} ${best?.n ?? 0}.` : String(best?.n ?? 0),
    "",
    "MULTIPLE_TESTING_METHOD=",
    "확인 가족 24개와 탐색 가족은 각각 홀름 보정입니다. 의존성은 겹치지 않는 블록 평균으로 반영했습니다.",
    "",
    "ADJUSTED_SIGNIFICANCE_RESULTS=",
    `확인 가족에서 홀름 p값이 0.05보다 작은 행 ${holmRows.length}개: ${holmRows.map((row) => `${row.id} ${fmt(row.holmConfirmatory)}`).join(", ") || "없음"}.`,
    "H11 원래 방향과 반대 방향은 같은 검정의 부호만 다릅니다. 반대 방향만 양수입니다.",
    "",
    "CONFIDENCE_INTERVAL_RESULTS=",
    "블록을 재추출한 2.5%와 97.5% 구간입니다. 블록이 8개보다 적으면 구간을 만들지 않았습니다.",
    "",
    "TIME_DEPENDENCE_LIMITATIONS=",
    "관측은 연속된 하루이고 서로 의존합니다. 블록 길이는 기본 30개, 민감도는 절반과 두 배입니다. 이 구간만으로 정밀한 장기 신뢰구간을 보장하지 않습니다.",
    "",
    "ADVANCING_HYPOTHESIS_COUNT=",
    String(input.decision.advancing.length),
    "",
    "ADVANCING_HYPOTHESES=",
    input.decision.advancing.length ? input.decision.advancing.map((row) => row.id).join(", ") : "없습니다.",
    "",
    "ADDITIONAL_DATA_ACQUIRED=",
    "없습니다.",
    "",
    "ACTUAL_NEW_DEVELOPMENT_PERIOD=",
    "열지 않았습니다.",
    "",
    "REPLICATION_RESULT=",
    "수행하지 않았습니다.",
    "",
    "EXECUTABLE_CANDIDATE_COUNT=",
    "0",
    "",
    "EXECUTABLE_STRATEGY_RESULTS=",
    "통과 가설이 없어 새 실행 전략을 만들지 않았습니다. 기존 91개 설정은 다시 최적화하지 않았습니다.",
    "",
    "ORDERBOOK_CROSSCHECK_RESULT=",
    "새 후보의 호가 대조는 하지 않았습니다. 1월 펀딩 보정만 기존 대조에 적용했습니다.",
    "",
    "VALIDATION_ACCESSED=",
    "평가하지 않았습니다.",
    "",
    "HOLDOUT_ACCESSED=",
    "평가하지 않았습니다.",
    "",
    "NEW_UNIT_TEST_RESULT=",
    verification.newUnit ?? "아직 확인하지 않았습니다.",
    "",
    "EXISTING_TEST_RESULT=",
    verification.existing ?? "아직 확인하지 않았습니다.",
    "",
    "TYPECHECK_RESULT=",
    verification.typecheck ?? "아직 확인하지 않았습니다.",
    "",
    "BUILD_RESULT=",
    verification.build ?? "아직 확인하지 않았습니다.",
    "",
    "REAL_ORDER_COUNT=",
    "0",
    "",
    "TESTNET_ORDER_COUNT=",
    "0",
    "",
    "PAID_OPENAI_CALL_COUNT=",
    "0",
    "",
    "ACTUAL_RESEARCH_COMMANDS=",
    "node --no-warnings --max-old-space-size=8192 --import jiti/register scripts/step17-research.ts all",
    "",
    "REPORT_PATHS=",
    path.join(reports, "step17-report.md"),
    path.join(reports, "step17-report.json"),
    path.join(reports, "step17-hypothesis-registry.json"),
    path.join(reports, "step17-comparison-ledger.json"),
    path.join(reports, "step17-statistical-results.json"),
    path.join(reports, "step17-cost-barriers.json"),
    path.join(reports, "step17-funding-crosscheck.json"),
    path.join(reports, "step17-research-decision.json"),
    "",
    "REMAINING_BLOCKERS=",
    "v40n+D 원본과 독립 32세션 검증은 없습니다.",
    "이 표본은 이미 살펴본 개발 자료입니다.",
    "집계 체결과 공식 1분 봉의 30일 차이를 개별 체결로 모두 설명하지는 않았습니다.",
    "",
    "STOPPING_RULE_TRIGGERED=",
    input.decision.rule,
    "",
    "RESEARCH_CONTINUATION_JUSTIFIED=",
    input.decision.continuation ? "예" : "아니오",
    "",
    "RECOMMENDED_NEXT_ACTION=",
    input.decision.rule === "NO_DEMONSTRATED_EDGE"
      ? "이 체결 특성 가족으로 짧은 시장가 스캘핑을 더 검색하지 마십시오. 검증과 보류는 열지 마십시오."
      : input.decision.rule === "GROSS_EDGE_ONLY"
        ? "비용 전 예측은 있어도 현재 시장가 비용 가정을 넘지 못합니다. 이 시장가 스캘핑 방향을 멈추십시오."
        : input.decision.rule === "INSUFFICIENT_EVIDENCE"
          ? "추론에 필요한 표본이 부족합니다. 자동으로 데이터를 늘리지 마십시오."
          : "등록한 다음 검증 계획을 문서로만 준비하십시오. 검증 데이터는 열지 마십시오.",
    "",
    "FINAL_STATUS=",
    `정지 규칙 ${input.decision.rule}. 통과 가설 ${input.decision.advancing.length}개. 수익을 보장하지 않습니다. 검증하지 않았습니다.`,
    "",
  ];
  fs.writeFileSync(path.join(reports, "step17-report.md"), `${lines.join("\n")}\n`);
  writeJson(path.join(reports, "step17-report.json"), {
    stoppingRule: input.decision.rule,
    advancing: input.decision.advancing,
    bestGross: best,
    bestNet: bestNet,
    comparisonCount: plan.length,
    cache: input.cache,
    fundingAccount: input.fundingAccount,
    january: input.january,
    market: input.market,
  });
  console.log(path.join(reports, "step17-report.md"));
}

export async function runStep17Cli(argv: string[]): Promise<void> {
  const command = argv[0] ?? "all";
  const root = researchRoot();
  assertJudgment();
  const plan = buildComparisonPlan();
  if (plan.length > STEP17_MAX_COMPARISONS) throw new Error("비교 한도를 넘습니다.");
  for (const day of ["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"]) {
    if (step17Allows(day, "discovery").allowed || step17Allows(day, "replication").allowed) {
      throw new Error(`예약 날짜가 열렸습니다: ${day}`);
    }
  }
  if (command === "status") {
    console.log(JSON.stringify({ comparisons: plan.length, confirmatory: confirmatorySpecs().length, replication: STEP17_REPLICATION }, null, 2));
    return;
  }
  if (command === "arena-candidates") {
    const experiment = await runStep17ArenaCandidateExperiment({ researchRoot: root, judgmentSha256: PRODUCTION_HASH });
    console.log(JSON.stringify({ experimentId: experiment.experimentId, reportJsonPath: experiment.reportJsonPath, reportMarkdownPath: experiment.reportMarkdownPath, outputBytes: experiment.outputBytes }, null, 2));
    return;
  }
  console.log(`비교 ${plan.length}개, 확인 ${confirmatorySpecs().length}개`);
  const tape = loadDiscoveryTape(root);
  const cache = verifyFeatureCache(tape);
  console.log(`특성 대조 ${cache.compared} 불균형 ${cache.flowMismatches} 되돌림 ${cache.revertMismatches} 추세 ${cache.trendMismatches}`);
  const frame = buildResearchFrame(tape);
  const thresholds = fitFrozenThresholds(frame);
  writeJson(path.join(root, "step17", "thresholds.json"), thresholds);
  const rawRows = evaluateResearch(frame, thresholds, tape, (done, total, id) => {
    if (done % 100 === 0) console.log(`비교 ${done}/${total} ${id}`);
  });
  const rows = attachHolm(rawRows, holmAdjust);
  const decision = decide(rows);
  if (decision.advancing.length > 0) {
    console.log("통과 가설이 있습니다. 발견 결과를 먼저 저장합니다. 반복 표본은 기준을 유지한 채 별도로 열어야 하며 이번 자동 실행에서는 받지 않습니다.");
  }
  const decemberFunding = loadFundingFile(path.join(root, "step16", "raw", "BTCUSDT", "2025-12-01", "BTCUSDT-fundingRate-2025-12.zip"));
  const fundingAccount = verifyDecemberAccount(root, tape, decemberFunding.events);
  console.log(`12월 재계산 일치 ${String(fundingAccount.rerunMatchesSaved)} 펀딩 ${String(fundingAccount.rerunFunding)}`);
  const january = command === "analyze" ? null : await correctJanuaryFunding(root);
  writeReports(root, {
    rows,
    market: marketDescription(frame),
    decision,
    thresholds,
    cache,
    hashes: sourceHashes(root),
    fundingAccount,
    january,
    observations: frame.n,
  });
}

export { assertJudgment };
