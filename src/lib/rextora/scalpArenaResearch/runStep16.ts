import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ARENA_DEFAULT_LEVERAGE, ARENA_DEFAULT_MARGIN, ARENA_DEFAULT_SL_RETURN_PCT, ARENA_DEFAULT_TP_RETURN_PCT } from "../scalpArena/constants";
import { sha256Hex } from "./checksum";
import { diskFreeBytes } from "./historicalImport";
import { createCausalCandleBuilder } from "./historicalCandleBuilder";
import { loadCandles, readBooks } from "./step15Day";
import { downloadFile, remoteSize, verifyOfficialChecksum } from "./step15Acquire";
import { parseFundingCsv, type FundingEvent } from "./step15Funding";
import { reportDir, researchRoot } from "./paths";
import { buildStrategyRegistry, qualificationReasons, type StrategyConfig } from "./step16Candidates";
import {
  PRODUCTION_JUDGMENT_SHA256,
  STEP16_BLOCKS,
  STEP16_COST,
  STEP16_MAX_DOWNLOAD_BYTES,
  STEP16_MAX_NEW_STORAGE_BYTES,
  STEP16_MIN_FREE_BYTES,
  STEP16_ORDERBOOK_DAYS,
  STEP16_SAMPLE,
  STEP16_SAMPLE_DAYS,
  STEP16_SAMPLE_END_MS,
  STEP16_SAMPLE_START_MS,
  STEP16_UNIVERSE,
  STEP16_VALIDATED,
  dayStartMs,
  sampleFilePlans,
  step16CanEvaluate,
  type Step16FilePlan,
} from "./step16Dataset";
import { idleSummary, simulateTape, type SimSummary } from "./step16Execution";
import {
  FEATURE_DEFINITIONS,
  HORIZONS_SEC,
  LOCKED_THRESHOLDS,
  compareMinuteCandles,
  copyTapeInto,
  countEmptySeconds,
  createIngestor,
  createSecondTape,
  minuteCandlesFromSeconds,
  observeForwardReturns,
  parseAggPrint,
  prepareTape,
  tapeFromBytes,
  tapeToBytes,
  type HorizonObservation,
  type IngestStats,
  type SecondTape,
} from "./step16TradeFeatures";

const STRESSES = [
  { name: "base", feeRate: STEP16_COST.verifiedTakerFeeRate, adjustmentBps: 2, delayMs: 0 },
  { name: "adj-4bps", feeRate: STEP16_COST.verifiedTakerFeeRate, adjustmentBps: 4, delayMs: 0 },
  { name: "adj-8bps", feeRate: STEP16_COST.verifiedTakerFeeRate, adjustmentBps: 8, delayMs: 0 },
  { name: "double-fee", feeRate: STEP16_COST.verifiedTakerFeeRate * 2, adjustmentBps: 2, delayMs: 0 },
  { name: "delay-500", feeRate: STEP16_COST.verifiedTakerFeeRate, adjustmentBps: 2, delayMs: 500 },
  { name: "combined", feeRate: STEP16_COST.verifiedTakerFeeRate * 2, adjustmentBps: 8, delayMs: 500 },
  { name: "production-fee-4bps", feeRate: STEP16_COST.productionAssumedFeeRate, adjustmentBps: 2, delayMs: 0 },
] as const;

interface SavedConfig {
  config: StrategyConfig;
  stresses: Record<string, SimSummary>;
  qualified: boolean;
  reasons: string[];
}

interface DayIntegrity {
  day: string;
  sourcePath: string;
  sourceSha256: string;
  stats: IngestStats;
  emptySeconds: number;
  candle: ReturnType<typeof compareMinuteCandles>;
  builder: ReturnType<typeof compareMinuteCandles>;
  builderDroppedOutOfOrder: number;
}

function stepRoot(root: string): string {
  return path.join(root, "step16");
}

function stopPath(root: string): string {
  return path.join(stepRoot(root), "STOP");
}

function shouldStop(root: string): boolean {
  return fs.existsSync(stopPath(root));
}

function dirSize(target: string): number {
  if (!fs.existsSync(target)) return 0;
  let total = 0;
  const stack = [target];
  while (stack.length) {
    const current = stack.pop();
    if (!current) break;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else total += fs.statSync(full).size;
    }
  }
  return total;
}

function assertJudgment(): void {
  const file = path.join(process.cwd(), "src/lib/rextora/scalpArena/judgment.ts");
  const actual = sha256Hex(fs.readFileSync(file));
  if (actual !== PRODUCTION_JUDGMENT_SHA256) {
    throw new Error(`프로덕션 판단 해시가 다릅니다. 기대 ${PRODUCTION_JUDGMENT_SHA256}, 실제 ${actual}`);
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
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
      else if (code !== 0) reject(new Error(`unzip exit ${code} ${zipPath}`));
      else resolve();
    });
  });
}

function findExisting(root: string, symbol: string, day: string, fileName: string): string | null {
  const candidates = [
    path.join(stepRoot(root), "raw", symbol, day, fileName),
    path.join(root, "step15", "raw", symbol, day, fileName),
    path.join(root, "historical", "binance-vision", symbol, day, fileName),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

async function ensureChecksum(filePath: string, checksumUrl: string, cap: { left: number }, transferred: { bytes: number }): Promise<void> {
  const checksumPath = `${filePath}.CHECKSUM`;
  if (fs.existsSync(checksumPath)) return;
  const response = await fetch(checksumUrl);
  if (!response.ok) return;
  const text = await response.text();
  fs.mkdirSync(path.dirname(checksumPath), { recursive: true });
  fs.writeFileSync(checksumPath, text);
  const size = Buffer.byteLength(text);
  transferred.bytes += size;
  cap.left -= size;
}

export async function acquireStep16(root = researchRoot()): Promise<Record<string, unknown>> {
  assertJudgment();
  const free = diskFreeBytes(root);
  if (free != null && free < STEP16_MIN_FREE_BYTES) throw new Error("디스크 여유가 20GiB보다 작습니다.");
  const plans = sampleFilePlans();
  const estimates: Array<Step16FilePlan & { status: number | null; estimatedBytes: number | null }> = [];
  for (const plan of plans) {
    if (shouldStop(root)) break;
    try {
      const probed = await remoteSize(plan.url);
      estimates.push({ ...plan, status: probed.status, estimatedBytes: probed.bytes });
      console.log(`크기 ${probed.status} ${probed.bytes ?? "없음"} ${plan.url}`);
    } catch (error) {
      estimates.push({ ...plan, status: null, estimatedBytes: null });
      console.log(`크기 실패 ${plan.url} ${error instanceof Error ? error.message : ""}`);
    }
  }
  const cap = { left: STEP16_MAX_DOWNLOAD_BYTES };
  const transferred = { bytes: 0 };
  const files: Array<Record<string, unknown>> = [];
  let stoppedReason: string | null = null;
  for (const plan of plans) {
    if (shouldStop(root)) {
      stoppedReason = "중단 파일이 있어 받기를 멈췄습니다.";
      break;
    }
    if (plan.url.includes("tardis") || plan.url.includes("/api/v3/order")) throw new Error("허용되지 않은 주소입니다.");
    const gate = step16CanEvaluate(plan.day, "integrity");
    if (!gate.allowed && plan.role !== "funding") {
      stoppedReason = gate.reason;
      break;
    }
    const fileName = plan.url.split("/").pop() ?? "download.bin";
    const existing = findExisting(root, plan.symbol, plan.day, fileName);
    if (existing) {
      await ensureChecksum(existing, plan.checksumUrl, cap, transferred);
      const check = verifyOfficialChecksum(existing);
      files.push({
        ...plan,
        path: existing,
        bytes: fs.statSync(existing).size,
        sha256: check.actual,
        checksumOk: check.ok,
        transferredBytes: 0,
        reused: true,
      });
      console.log(`재사용 ${existing} checksum ${String(check.ok)}`);
      continue;
    }
    const estimate = estimates.find((item) => item.url === plan.url)?.estimatedBytes ?? null;
    if (estimate != null && estimate > cap.left) {
      stoppedReason = `다음 파일 ${estimate}바이트가 남은 8GiB 전송 한도를 넘습니다.`;
      break;
    }
    if (dirSize(stepRoot(root)) + (estimate ?? 0) > STEP16_MAX_NEW_STORAGE_BYTES) {
      stoppedReason = "새 연구 저장 공간이 12GiB 한도에 닿습니다.";
      break;
    }
    const freeNow = diskFreeBytes(root);
    if (freeNow != null && freeNow < STEP16_MIN_FREE_BYTES) {
      stoppedReason = "디스크 여유가 20GiB보다 작아졌습니다.";
      break;
    }
    const dest = path.join(stepRoot(root), "raw", plan.symbol, plan.day, fileName);
    try {
      await ensureChecksum(dest, plan.checksumUrl, cap, transferred);
      const saved = await downloadFile(plan.url, dest, cap);
      const check = verifyOfficialChecksum(dest);
      transferred.bytes += saved.downloaded;
      files.push({
        ...plan,
        path: dest,
        bytes: saved.bytes,
        sha256: saved.sha256,
        checksumOk: check.ok,
        transferredBytes: saved.downloaded,
        reused: saved.reused,
      });
      console.log(`받음 ${saved.downloaded} ${dest} checksum ${String(check.ok)}`);
      if (check.ok === false) {
        stoppedReason = `체크섬이 맞지 않습니다: ${dest}`;
        break;
      }
    } catch (error) {
      stoppedReason = error instanceof Error ? error.message : "받기 실패";
      console.log(stoppedReason);
      break;
    }
  }
  const coverage = {
    estimatedRemoteBytes: estimates.reduce((sum, item) => sum + (item.estimatedBytes ?? 0), 0),
    estimatedFiles: estimates,
    transferredBytes: transferred,
    storedStep16Bytes: dirSize(stepRoot(root)),
    stoppedReason,
    files,
    noteKo: "추정 크기는 서버가 알려 준 길이입니다. 전송 바이트는 이번에 실제로 받은 양입니다. 저장 바이트는 step16 폴더입니다. 재사용한 STEP 15 파일은 전송 0이며 step16 저장에 다시 복사하지 않았습니다.",
  };
  writeJson(path.join(stepRoot(root), "coverage-files.json"), coverage);
  return coverage;
}

async function buildDay(root: string, day: string, aggPath: string): Promise<DayIntegrity> {
  const start = dayStartMs(day);
  const tape = createSecondTape(start, 86_400);
  const ingest = createIngestor(tape);
  const builder = createCausalCandleBuilder([]);
  await streamUnzipLines(aggPath, (line) => {
    const parsed = parseAggPrint(line);
    if (!parsed.print) {
      if (parsed.issues.length) ingest.stats.invalid += 1;
      return;
    }
    ingest.add(parsed.print);
    builder.add({
      id: parsed.print.id,
      exchangeMs: parsed.print.exchangeMs,
      price: parsed.print.price,
      qty: parsed.print.qty,
      takerBuy: !parsed.print.buyerIsMaker,
    });
  });
  ingest.stats.emptySeconds = countEmptySeconds(tape);
  const klineName = `BTCUSDT-1m-${day}.zip`;
  const klinePath = findExisting(root, "BTCUSDT", day, klineName);
  const official = klinePath ? await loadCandles(klinePath) : [];
  const rebuilt = minuteCandlesFromSeconds(tape, start);
  const built = builder.completed(start + 86_400_000);
  const integrity: DayIntegrity = {
    day,
    sourcePath: aggPath,
    sourceSha256: sha256Hex(fs.readFileSync(aggPath)),
    stats: ingest.stats,
    emptySeconds: ingest.stats.emptySeconds,
    candle: compareMinuteCandles(rebuilt, official),
    builder: compareMinuteCandles(built, official),
    builderDroppedOutOfOrder: builder.stats().outOfOrder,
  };
  const bin = path.join(stepRoot(root), "bars", `BTCUSDT-${day}.s16b`);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, tapeToBytes(tape));
  writeJson(path.join(stepRoot(root), "bars", `BTCUSDT-${day}.integrity.json`), integrity);
  console.log(`요약 ${day} 집계 ${ingest.stats.rows} 비어 있음 ${ingest.stats.emptySeconds} 캔들 불일치 ${integrity.candle.priceMismatches}`);
  return integrity;
}

function loadFunding(root: string): { events: FundingEvent[] | null; path: string | null; checksumOk: boolean | null } {
  const name = "BTCUSDT-fundingRate-2025-12.zip";
  const file = findExisting(root, "BTCUSDT", "2025-12-01", name);
  if (!file) return { events: null, path: null, checksumOk: null };
  const check = verifyOfficialChecksum(file);
  try {
    const text = spawnText(file);
    return { events: parseFundingCsv(text), path: file, checksumOk: check.ok };
  } catch (error) {
    console.log(`펀딩 파일을 읽지 못했습니다. ${error instanceof Error ? error.message : ""}`);
    return { events: null, path: file, checksumOk: check.ok };
  }
}

function spawnText(zipPath: string): string {
  return execFileSync("unzip", ["-p", zipPath], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function contiguousDays(root: string): string[] {
  const days: string[] = [];
  for (const day of STEP16_SAMPLE_DAYS) {
    const agg = findExisting(root, "BTCUSDT", day, `BTCUSDT-aggTrades-${day}.zip`);
    if (!agg) break;
    days.push(day);
  }
  return days;
}

async function materializeBars(root: string): Promise<{ days: string[]; integrity: DayIntegrity[] }> {
  const days = contiguousDays(root);
  const integrity: DayIntegrity[] = [];
  for (const day of days) {
    if (shouldStop(root)) break;
    const gate = step16CanEvaluate(day, "integrity");
    if (!gate.allowed) throw new Error(gate.reason);
    const agg = findExisting(root, "BTCUSDT", day, `BTCUSDT-aggTrades-${day}.zip`);
    if (!agg) break;
    const sidecar = path.join(stepRoot(root), "bars", `BTCUSDT-${day}.integrity.json`);
    const bin = path.join(stepRoot(root), "bars", `BTCUSDT-${day}.s16b`);
    const sourceHash = sha256Hex(fs.readFileSync(agg));
    if (fs.existsSync(sidecar) && fs.existsSync(bin)) {
      const saved = JSON.parse(fs.readFileSync(sidecar, "utf8")) as DayIntegrity;
      if (saved.sourceSha256 === sourceHash) {
        integrity.push(saved);
        console.log(`요약 재사용 ${day}`);
        continue;
      }
    }
    integrity.push(await buildDay(root, day, agg));
  }
  return { days: integrity.map((item) => item.day), integrity };
}

function loadTape(root: string, days: string[]): SecondTape {
  const tape = createSecondTape(STEP16_SAMPLE_START_MS, days.length * 86_400);
  days.forEach((day, index) => {
    const bin = path.join(stepRoot(root), "bars", `BTCUSDT-${day}.s16b`);
    const dayTape = tapeFromBytes(fs.readFileSync(bin));
    copyTapeInto(tape, dayTape, index * 86_400);
  });
  return tape;
}

function configFile(root: string, id: string): string {
  return path.join(stepRoot(root), "configs", `${id.replaceAll(":", "__")}.json`);
}

function evaluateConfigs(root: string, tape: SecondTape, funding: FundingEvent[] | null): { saved: SavedConfig[]; observations: HorizonObservation[] } {
  const prepared = prepareTape(tape);
  const observations = observeForwardReturns(tape, prepared.carried);
  const segmentEndMs = STEP16_SAMPLE_START_MS + tape.seconds * 1000;
  const saved: SavedConfig[] = [];
  for (const config of buildStrategyRegistry()) {
    if (shouldStop(root)) break;
    const file = configFile(root, config.id);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as SavedConfig;
      if (parsed.stresses.base && parsed.stresses["adj-4bps"]) {
        saved.push(parsed);
        console.log(`평가 재사용 ${config.id}`);
        continue;
      }
    }
    const started = Date.now();
    const stresses: Record<string, SimSummary> = {};
    if (config.entry === "wait") {
      for (const stress of STRESSES) {
        const idle = idleSummary(config.id);
        idle.feeRate = stress.feeRate;
        idle.adjustmentBps = stress.adjustmentBps;
        idle.delayMs = stress.delayMs;
        idle.fundingComplete = funding != null;
        stresses[stress.name] = idle;
      }
    } else {
      for (const stress of STRESSES) {
        if (shouldStop(root)) break;
        stresses[stress.name] = simulateTape({
          tape,
          carried: prepared.carried,
          signal: prepared.signals[config.entry],
          trend: prepared.trend,
          volatility: prepared.volatility,
          intensity: prepared.intensity,
          entry: config.entry,
          exit: config.exit,
          feeRate: stress.feeRate,
          adjustmentBps: stress.adjustmentBps,
          delayMs: stress.delayMs,
          funding,
          segmentEndMs,
          id: config.id,
        });
      }
    }
    if (!stresses.base || !stresses["adj-4bps"]) break;
    const base = stresses.base;
    const reasons = qualificationReasons({
      entry: config.entry,
      accountProfit: base.accountProfit,
      closedNet: base.closedNet,
      closedTrades: base.closed,
      expectedNetPerClosedTrade: base.expectedNetPerClosedTrade,
      maxMarkDrawdown: base.maxMarkDrawdown,
      averageHoldMs: base.averageHoldMs,
      maxHoldMs: base.maxHoldMs,
      fundingComplete: base.fundingComplete,
      accountingOk: base.accountingOk,
      datesWithTrades: base.datesWithTrades,
      blockClosedNet: base.blockClosedNet,
      maxWinNet: base.maxWinNet,
      positiveClosedSum: base.positiveClosedSum,
      higherCostAccountProfit: stresses["adj-4bps"].accountProfit,
    });
    const row: SavedConfig = { config, stresses, qualified: reasons.length === 0, reasons };
    writeJson(file, row);
    saved.push(row);
    console.log(`평가 ${config.id} ${Date.now() - started}ms 계좌 ${base.accountProfit} 청산 ${base.closed}`);
  }
  return { saved, observations };
}

function step15Correction(): Record<string, unknown> {
  const ranking = JSON.parse(fs.readFileSync(path.join(researchRoot(), "reports/step15-candidate-ranking.json"), "utf8")) as Array<{
    id: string;
    totalAccountProfit: number;
    closedNet: number;
    executed: number;
    expectedNetPerTrade: number | string;
  }>;
  const ablation = JSON.parse(fs.readFileSync(path.join(researchRoot(), "reports/step15-feature-contribution.json"), "utf8")) as {
    accountOnEightDays: Record<string, { account: number; closed: number; trades: number }>;
  };
  const trading = ranking.filter((row) => row.id !== "wait").sort((a, b) => b.totalAccountProfit - a.totalAccountProfit);
  const best = trading[0];
  const frozen = ranking.find((row) => row.id === "frozen:protection:native");
  const closedAverage = frozen && frozen.executed ? frozen.closedNet / frozen.executed : null;
  return {
    registeredBestId: best?.id ?? null,
    registeredBestAccount: best?.totalAccountProfit ?? null,
    registeredBestReportedExpected: best?.expectedNetPerTrade ?? null,
    ablationBookAccount: ablation.accountOnEightDays.book?.account ?? null,
    ablationTradeAccount: ablation.accountOnEightDays.taker?.account ?? null,
    frozenAccount: frozen?.totalAccountProfit ?? null,
    frozenClosedNet: frozen?.closedNet ?? null,
    frozenTrades: frozen?.executed ?? null,
    frozenReportedExpected: frozen?.expectedNetPerTrade ?? null,
    frozenClosedAverage: closedAverage,
    noteKo: "등록 전략 순위에서는 frozen:protection:500ms가 -22.75280915 USDT로 가장 덜 잃었습니다. 전체 실험에는 체결 특성 제거 -19.00968771과 호가 특성 제거 -19.96266630이 있고, 이쪽이 등록 전략보다 손실이 작습니다. 둘 다 통과 후보가 아닙니다. 기존 보고의 건당 기대값은 계좌 손익을 청산 건수로 나눈 값입니다. 청산 손익만 나누면 값이 다릅니다.",
  };
}

async function crossCheck(root: string, saved: SavedConfig[], fundingEvents: FundingEvent[] | null): Promise<Record<string, unknown>> {
  const trading = saved
    .filter((row) => row.config.entry !== "wait" && row.stresses.base)
    .sort((a, b) => b.stresses.base.accountProfit - a.stresses.base.accountProfit);
  const picked = [...trading.slice(0, 4), ...saved.filter((row) => row.config.entry === "wait")];
  const rows: Array<Record<string, unknown>> = [];
  for (const item of STEP16_ORDERBOOK_DAYS) {
    if (shouldStop(root)) break;
    const gate = step16CanEvaluate(item.day, "crosscheck");
    if (!gate.allowed) {
      rows.push({ ...item, error: gate.reason });
      continue;
    }
    const agg = findExisting(root, item.symbol, item.day, `${item.symbol}-aggTrades-${item.day}.zip`);
    const book = path.join(root, "step15", "raw", item.symbol, item.day, `${item.symbol}.csv.gz`);
    if (!agg || !fs.existsSync(book)) {
      rows.push({ ...item, error: "체결 또는 호가 파일이 없습니다." });
      continue;
    }
    const dayTape = createSecondTape(dayStartMs(item.day), 86_400);
    const ingest = createIngestor(dayTape);
    await streamUnzipLines(agg, (line) => {
      const parsed = parseAggPrint(line);
      if (parsed.print) ingest.add(parsed.print);
    });
    const prepared = prepareTape(dayTape);
    const quotes = {
      firstMs: new Float64Array(86_400),
      bid: new Float64Array(86_400),
      ask: new Float64Array(86_400),
      bidQty: new Float64Array(86_400),
      askQty: new Float64Array(86_400),
    };
    let books = 0;
    let invalidBooks = 0;
    for await (const snapshot of readBooks(book, item.symbol)) {
      books += 1;
      if (!snapshot.valid || snapshot.bids.length === 0 || snapshot.asks.length === 0) {
        invalidBooks += 1;
        continue;
      }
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
    for (const row of picked) {
      const dayFunding = item.day.startsWith("2025-12") ? fundingEvents : null;
      const common = {
        tape: dayTape,
        carried: prepared.carried,
        signal: prepared.signals[row.config.entry],
        trend: prepared.trend,
        volatility: prepared.volatility,
        intensity: prepared.intensity,
        entry: row.config.entry,
        exit: row.config.exit,
        feeRate: STEP16_COST.verifiedTakerFeeRate,
        delayMs: 0,
        funding: dayFunding,
        segmentEndMs: dayTape.startMs + 86_400_000,
        collectFills: true,
        id: row.config.id,
      };
      const trade = simulateTape({ ...common, adjustmentBps: 2 });
      const quote = simulateTape({ ...common, adjustmentBps: 0, quotes });
      const bookFills = new Map((quote.fills ?? []).map((fill) => [`${fill.decisionMs}:${fill.side}`, fill]));
      let matched = 0;
      let entryDiffSum = 0;
      let exitDiffSum = 0;
      for (const fill of trade.fills ?? []) {
        const other = bookFills.get(`${fill.decisionMs}:${fill.side}`);
        if (!other) continue;
        matched += 1;
        entryDiffSum += fill.entry - other.entry;
        exitDiffSum += fill.exit - other.exit;
      }
      rows.push({
        symbol: item.symbol,
        day: item.day,
        previouslyScored: true,
        independentValidation: false,
        configId: row.config.id,
        books,
        invalidBooks,
        tradeCountProxy: trade.closed,
        tradeCountBook: quote.closed,
        tradeNet: trade.accountProfit,
        bookNet: quote.accountProfit,
        tradeDrawdown: trade.maxMarkDrawdown,
        bookDrawdown: quote.maxMarkDrawdown,
        tradeFees: trade.fees,
        bookFees: quote.fees,
        tradeExecutionCost: trade.modeledExecutionCost,
        bookExecutionCost: quote.modeledExecutionCost,
        thinEntrySkips: quote.thinEntrySkips,
        thinExits: quote.thinExits,
        matchedFills: matched,
        meanEntryPriceDiff: matched ? entryDiffSum / matched : null,
        meanExitPriceDiff: matched ? exitDiffSum / matched : null,
        noteKo: "같은 체결 신호로 비교했습니다. 체결 수가 다르면 같은 거래 집단이 아닙니다. 이 날짜는 이전에 본 개발 날짜라 검증이 아닙니다.",
      });
    }
    console.log(`호가 대조 ${item.symbol} ${item.day} 스냅샷 ${books}`);
  }
  return {
    selectedConfigIds: picked.map((row) => row.config.id),
    selectionRuleKo: "통과 후보가 없어도, 개발 계좌 손익이 높은 거래 설정 4개와 대기를 진단용으로 비교합니다. 기준은 바꾸지 않았습니다.",
    rows,
  };
}

function fmt(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "계산할 수 없음";
  return value.toFixed(8);
}

function writeReports(root: string, input: {
  coverage: Record<string, unknown> | null;
  days: string[];
  integrity: DayIntegrity[];
  fundingPath: string | null;
  fundingEvents: number | null;
  fundingChecksum: boolean | null;
  saved: SavedConfig[];
  observations: HorizonObservation[];
  cross: Record<string, unknown> | null;
  stopped: boolean;
}): void {
  const baseRows = input.saved.filter((row) => row.stresses.base);
  const trading = baseRows.filter((row) => row.config.entry !== "wait").sort((a, b) => b.stresses.base.accountProfit - a.stresses.base.accountProfit);
  const wait = baseRows.find((row) => row.config.entry === "wait") ?? null;
  const best = trading[0] ?? null;
  const qualified = baseRows.filter((row) => row.qualified);
  const experiments = baseRows.flatMap((row) => Object.entries(row.stresses).map(([name, summary]) => ({
    id: `${row.config.id}|${name}`,
    configId: row.config.id,
    stress: name,
    accountProfit: summary.accountProfit,
    closedNet: summary.closedNet,
    closed: summary.closed,
    expectedNetPerClosedTrade: summary.expectedNetPerClosedTrade,
    qualified: name === "base" ? row.qualified : false,
  })));
  experiments.sort((a, b) => b.accountProfit - a.accountProfit);
  const correction = step15Correction();
  const byFamily: Record<string, { bestId: string; account: number; closed: number }> = {};
  for (const row of trading) {
    const key = row.config.familyKo;
    const current = byFamily[key];
    if (!current || row.stresses.base.accountProfit > current.account) {
      byFamily[key] = { bestId: row.config.id, account: row.stresses.base.accountProfit, closed: row.stresses.base.closed };
    }
  }
  const byExit: Record<string, { bestId: string; account: number; closed: number }> = {};
  for (const row of trading) {
    const key = row.config.exit;
    const current = byExit[key];
    if (!current || row.stresses.base.accountProfit > current.account) {
      byExit[key] = { bestId: row.config.id, account: row.stresses.base.accountProfit, closed: row.stresses.base.closed };
    }
  }
  const crossRows = Array.isArray(input.cross?.rows) ? input.cross.rows as Array<Record<string, unknown>> : [];
  const diagnosticRows = crossRows.filter((row) => row.configId !== "wait:baseline" && typeof row.tradeNet === "number");
  const sumCross = (key: string) => diagnosticRows.reduce((total, row) => total + (typeof row[key] === "number" ? row[key] as number : 0), 0);
  const meanCross = (key: string) => {
    const values = diagnosticRows.map((row) => row[key]).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
  };
  const crossText = diagnosticRows.length
    ? `진단 행 ${diagnosticRows.length}. 체결 대리 건수 합 ${sumCross("tradeCountProxy")} 호가 건수 합 ${sumCross("tradeCountBook")} 맞춘 체결 ${sumCross("matchedFills")}. 체결 대리 손익 합 ${fmt(sumCross("tradeNet"))} 호가 손익 합 ${fmt(sumCross("bookNet"))}. 행 평균 진입가 차이 ${fmt(meanCross("meanEntryPriceDiff"))} 행 평균 청산가 차이 ${fmt(meanCross("meanExitPriceDiff"))}. 얇은 진입 건너뜀 ${sumCross("thinEntrySkips")} 얇은 청산 ${sumCross("thinExits")}. 합계는 설정별 날짜를 더한 진단값이며 하나의 계좌가 아닙니다. 이 날짜는 이전 개발 날짜라 독립 검증이 아닙니다. 2026-01-01 대조는 12월 펀딩 파일만 있어서 펀딩이 빠졌고, 그 날짜의 대조 성적은 불완전합니다.`
    : input.cross ? "호가 대조 행이 없습니다." : "하지 않았습니다.";
  const verificationPath = path.join(stepRoot(root), "verification.json");
  const verification = fs.existsSync(verificationPath)
    ? JSON.parse(fs.readFileSync(verificationPath, "utf8")) as { newUnit?: string; existing?: string; typecheck?: string; build?: string }
    : {};
  const coverage = input.coverage;
  const estimated = typeof coverage?.estimatedRemoteBytes === "number" ? coverage.estimatedRemoteBytes : null;
  const transferred = coverage && typeof coverage.transferredBytes === "object" && coverage.transferredBytes && "bytes" in coverage.transferredBytes
    ? Number((coverage.transferredBytes as { bytes: number }).bytes)
    : null;
  const ledger = baseRows.map((row) => ({
    id: row.config.id,
    family: row.config.familyKo,
    entry: row.config.entry,
    exit: row.config.exit,
    reasonKo: row.config.reasonKo,
    qualified: row.qualified,
    reasons: row.reasons,
    base: row.stresses.base,
    stresses: Object.fromEntries(Object.entries(row.stresses).map(([name, summary]) => [name, {
      accountProfit: summary.accountProfit,
      closedNet: summary.closedNet,
      closed: summary.closed,
      fees: summary.fees,
      modeledExecutionCost: summary.modeledExecutionCost,
      funding: summary.funding,
      maxMarkDrawdown: summary.maxMarkDrawdown,
      expectedNetPerClosedTrade: summary.expectedNetPerClosedTrade,
    }])),
  }));
  const bestBase = best?.stresses.base ?? null;
  const reports = reportDir(root);
  fs.mkdirSync(reports, { recursive: true });
  const manifest = {
    validated: STEP16_VALIDATED,
    judgmentSha256: PRODUCTION_JUDGMENT_SHA256,
    universe: STEP16_UNIVERSE,
    sample: STEP16_SAMPLE,
    blocks: STEP16_BLOCKS,
    actualDays: input.days,
    sampleFrozenBeforePerformance: true,
    validationAccessed: false,
    holdoutAccessed: false,
    cost: STEP16_COST,
    thresholds: LOCKED_THRESHOLDS,
    features: FEATURE_DEFINITIONS,
    configurationCount: buildStrategyRegistry().length,
    productionReference: {
      margin: ARENA_DEFAULT_MARGIN,
      leverage: ARENA_DEFAULT_LEVERAGE,
      takeProfitMarginPct: ARENA_DEFAULT_TP_RETURN_PCT,
      stopMarginPct: ARENA_DEFAULT_SL_RETURN_PCT,
      trailGapPct: 0.35,
      noteKo: "프로덕션 기본값을 읽기만 했습니다. 레버리지와 청산 규칙은 바꾸지 않았습니다.",
    },
    missingV40nD: "v40n+D 원본과 독립 32세션 검증은 아직 없습니다. 가정으로 다시 만들지 않았습니다.",
  };
  writeJson(path.join(reports, "step16-manifest.json"), manifest);
  writeJson(path.join(reports, "step16-feature-definitions.json"), { thresholds: LOCKED_THRESHOLDS, features: FEATURE_DEFINITIONS, horizons: HORIZONS_SEC });
  writeJson(path.join(reports, "step16-data-coverage.json"), {
    coverage,
    days: input.days,
    integrity: input.integrity,
    fundingPath: input.fundingPath,
    fundingEvents: input.fundingEvents,
    fundingChecksum: input.fundingChecksum,
    wholeUniverseEvaluated: false,
  });
  writeJson(path.join(reports, "step16-experiment-ledger.json"), ledger);
  writeJson(path.join(reports, "step16-candidate-ranking.json"), {
    registeredStrategyRanking: trading.map((row) => ({
      id: row.config.id,
      accountProfit: row.stresses.base.accountProfit,
      closedNet: row.stresses.base.closedNet,
      expectedNetPerClosedTrade: row.stresses.base.expectedNetPerClosedTrade,
      closed: row.stresses.base.closed,
      qualified: row.qualified,
      reasons: row.reasons,
    })),
    completeExperimentRanking: experiments,
    noteKo: "등록 전략 순위는 기본 비용의 설정만 담습니다. 전체 실험 순위는 비용 변형을 포함합니다. 대기는 기준이지 수익 후보가 아닙니다.",
  });
  writeJson(path.join(reports, "step16-cost-sensitivity.json"), best ? best.stresses : {});
  writeJson(path.join(reports, "step16-orderbook-crosscheck.json"), input.cross ?? { rows: [], noteKo: "호가 대조를 하지 못했습니다." });
  const labeled = {
    INITIAL_GIT_STATE: "eefc4ec main. 기존 작업 트리에 관련 없는 수정이 있었습니다. 커밋, 리셋, 푸시는 하지 않았습니다.",
    FILES_CREATED: [
      "src/lib/rextora/scalpArenaResearch/step16Dataset.ts",
      "src/lib/rextora/scalpArenaResearch/step16TradeFeatures.ts",
      "src/lib/rextora/scalpArenaResearch/step16Candidates.ts",
      "src/lib/rextora/scalpArenaResearch/step16Execution.ts",
      "src/lib/rextora/scalpArenaResearch/runStep16.ts",
      "scripts/step16-research.ts",
      "tests/scalpArenaResearch.step16.test.ts",
    ],
    FILES_MODIFIED: [],
    PRODUCTION_ENGINE_PRESERVED: "판단식, 캔들 백테스트, 전략 검색, 실주문, UI, 재무 기본값은 바꾸지 않았습니다.",
    BASELINE_HASH_RESULT: `일치 ${PRODUCTION_JUDGMENT_SHA256}`,
    STEP15_REPORTING_CORRECTIONS: correction,
    HISTORICAL_SOURCE_URLS: [
      "https://data.binance.vision/data/futures/um/daily/aggTrades/",
      "https://data.binance.vision/data/futures/um/daily/klines/",
      "https://data.binance.vision/data/futures/um/daily/trades/",
      "https://data.binance.vision/data/futures/um/monthly/fundingRate/",
      "https://github.com/binance/binance-public-data",
      STEP16_COST.feeSourceUrl,
    ],
    DATASET_UNIVERSE: STEP16_UNIVERSE,
    ACTUAL_DEVELOPMENT_PERIOD: { planned: STEP16_SAMPLE, actualDays: input.days },
    ACTUAL_SYMBOLS: input.days.length ? ["BTCUSDT"] : [],
    ACTUAL_INDEPENDENT_DATES: input.days.filter((day) => day !== "2025-12-01"),
    DOWNLOADED_BYTES: { estimatedRemoteBytes: estimated, transferredBytes: transferred, storedStep16Bytes: dirSize(stepRoot(root)) },
    TOTAL_STORAGE: dirSize(stepRoot(root)),
    DATA_INTEGRITY_RESULT: input.integrity,
    TRADE_FEATURES_IMPLEMENTED: FEATURE_DEFINITIONS.map((feature) => feature.id),
    STRATEGY_FAMILIES_TESTED: Object.keys(byFamily),
    CONFIGURATION_COUNT: baseRows.length,
    TOTAL_EXPERIMENT_COUNT: experiments.length,
    BASELINE_RESULTS: wait?.stresses.base ?? null,
    TRADE_FLOW_RESULTS: byFamily["공격적 체결 이어가기"] ?? null,
    MOMENTUM_RESULTS: byFamily["짧은 모멘텀"] ?? null,
    MEAN_REVERSION_RESULTS: byFamily["짧은 평균 회귀"] ?? null,
    BREAKOUT_RESULTS: { volume: byFamily["거래량 확인 돌파"] ?? null, volatility: byFamily["변동성 돌파"] ?? null },
    VWAP_RESULTS: { revert: byFamily["VWAP 평균 회귀"] ?? null, trend: byFamily["VWAP 추세 이어가기"] ?? null },
    COMBINED_STRATEGY_RESULTS: { acceleration: byFamily["체결 가속"] ?? null, divergence: byFamily["가격과 체결 괴리"] ?? null, cost: byFamily["비용을 의식한 조합"] ?? null },
    HOLDING_PERIOD_RESULTS: trading.filter((row) => row.config.exit.startsWith("fixed")).slice(0, 12).map((row) => ({
      id: row.config.id,
      accountProfit: row.stresses.base.accountProfit,
      averageHoldMs: row.stresses.base.averageHoldMs,
    })),
    EXIT_RULE_RESULTS: byExit,
    COST_SENSITIVITY_RESULTS: best ? Object.fromEntries(Object.entries(best.stresses).map(([name, summary]) => [name, summary.accountProfit])) : null,
    MARKET_CONDITION_RESULTS: bestBase?.byCondition ?? null,
    QUALIFIED_CANDIDATE_COUNT: qualified.length,
    CANDIDATE_SHORTLIST: qualified.map((row) => row.config.id),
    BEST_TRADING_CONFIGURATION: best ? { id: best.config.id, qualified: best.qualified, reasons: best.reasons } : null,
    NET_ACCOUNT_PROFIT: bestBase?.accountProfit ?? null,
    EXPECTED_NET_PROFIT_PER_TRADE: bestBase?.expectedNetPerClosedTrade ?? null,
    PROFIT_FACTOR: bestBase?.profitFactor ?? null,
    MAXIMUM_DRAWDOWN: bestBase?.maxMarkDrawdown ?? null,
    LONGEST_LOSING_STREAK: bestBase?.longestLosingStreak ?? null,
    AVERAGE_HOLDING_TIME: bestBase?.averageHoldMs ?? null,
    PERFORMANCE_BY_DATE: bestBase?.byDay ?? null,
    PERFORMANCE_BY_SYMBOL: bestBase ? { BTCUSDT: bestBase.accountProfit } : null,
    ORDERBOOK_CROSSCHECK_RESULT: input.cross,
    EXECUTION_MODEL_LIMITATIONS: "역사적 체결은 새 시장가의 매수·매도 호가를 알려 주지 않습니다. 결정 뒤 첫 체결 가격에 불리한 조정을 더한 대리값입니다. 스프레드를 두 번 빼지 않았습니다. 체결을 보장하지 않습니다.",
    STATISTICAL_SAMPLE_LIMITATIONS: "한 종목의 연속 30일 이하입니다. 거래는 서로 겹치고 날짜도 독립이 아닙니다. 10일 블록 3개의 분산은 확정 구간이 아닙니다. 2025-12-01은 이전에 점수를 본 날입니다.",
    VALIDATION_ACCESSED: false,
    HOLDOUT_ACCESSED: false,
    OBSERVATIONS: input.observations,
    REAL_ORDER_COUNT: 0,
    TESTNET_ORDER_COUNT: 0,
    PAID_OPENAI_CALL_COUNT: 0,
    TARDIS_DOWNLOAD_COUNT: 0,
    STOPPED: input.stopped,
  };
  writeJson(path.join(reports, "step16-report.json"), labeled);
  const lines = [
    "INITIAL_GIT_STATE=",
    labeled.INITIAL_GIT_STATE,
    "",
    "FILES_CREATED=",
    ...labeled.FILES_CREATED,
    "",
    "FILES_MODIFIED=",
    "없습니다.",
    "",
    "PRODUCTION_ENGINE_PRESERVED=",
    labeled.PRODUCTION_ENGINE_PRESERVED,
    "",
    "BASELINE_HASH_RESULT=",
    labeled.BASELINE_HASH_RESULT,
    "",
    "STEP15_REPORTING_CORRECTIONS=",
    String(correction.noteKo),
    `등록 전략 최고 ${String(correction.registeredBestId)} 계좌 ${fmt(correction.registeredBestAccount as number)}.`,
    `체결 특성 제거 계좌 ${fmt(correction.ablationTradeAccount as number)}. 호가 특성 제거 계좌 ${fmt(correction.ablationBookAccount as number)}.`,
    `기존 판단의 보고된 건당 값은 ${fmt(correction.frozenReportedExpected as number)}이고, 청산 손익만 나누면 ${fmt(correction.frozenClosedAverage as number)}입니다.`,
    "",
    "HISTORICAL_SOURCE_URLS=",
    ...labeled.HISTORICAL_SOURCE_URLS,
    "",
    "DATASET_UNIVERSE=",
    "BTCUSDT ETHUSDT SOLUSDT BNBUSDT XRPUSDT, 2025-12-01부터 2026-11-30 UTC. 이번 실행이 전체를 평가하지는 않았습니다.",
    "",
    "ACTUAL_DEVELOPMENT_PERIOD=",
    `계획 ${STEP16_SAMPLE.from}부터 ${STEP16_SAMPLE.to}. 실제 요약 일수 ${input.days.length}. ${input.days[0] ?? "없음"}부터 ${input.days.at(-1) ?? "없음"}.`,
    "",
    "ACTUAL_SYMBOLS=",
    input.days.length ? "BTCUSDT" : "없음",
    "",
    "ACTUAL_INDEPENDENT_DATES=",
    `${labeled.ACTUAL_INDEPENDENT_DATES.length}일. 2025-12-01은 이전 점수에 포함되어 독립 날짜에서 뺐습니다.`,
    "",
    "DOWNLOADED_BYTES=",
    `추정 ${estimated ?? "계산할 수 없음"} 전송 ${transferred ?? "계산할 수 없음"} 저장 ${labeled.TOTAL_STORAGE}`,
    "",
    "TOTAL_STORAGE=",
    String(labeled.TOTAL_STORAGE),
    "",
    "DATA_INTEGRITY_RESULT=",
    input.integrity.length ? input.integrity.map((day) => `${day.day} 집계 ${day.stats.rows} 중복 ${day.stats.duplicateIds} 순서 ${day.stats.outOfOrder} 빈초 ${day.emptySeconds} 가격불일치 ${day.candle.priceMismatches} 수량불일치 ${day.candle.quantityMismatches}`).join("\n") : "요약 전",
    "공식 체크섬이 맞는 집계 체결을 1분 봉과 다시 묶으면 일부 분이 다릅니다. STEP 15에서 개별 체결은 공식 1분 봉과 맞았고, 차이는 집계 체결의 시각 묶음 때문입니다. 빈 초는 체결이 없는 초이며 체결을 만들지 않았습니다. 호가는 만들지 않았습니다.",
    "",
    "TRADE_FEATURES_IMPLEMENTED=",
    FEATURE_DEFINITIONS.map((feature) => `${feature.id} ${feature.name}`).join(", "),
    "",
    "STRATEGY_FAMILIES_TESTED=",
    Object.keys(byFamily).join(", ") || "아직 없음",
    "",
    "CONFIGURATION_COUNT=",
    String(baseRows.length),
    "",
    "TOTAL_EXPERIMENT_COUNT=",
    String(experiments.length),
    "",
    "BASELINE_RESULTS=",
    wait ? `대기 거래 ${wait.stresses.base.closed} 수수료 ${fmt(wait.stresses.base.fees)} 손익 ${fmt(wait.stresses.base.accountProfit)} 잔액 ${fmt(wait.stresses.base.endingEquity)} 낙폭 ${fmt(wait.stresses.base.maxMarkDrawdown)}` : "대기 결과가 없습니다.",
    "",
    "TRADE_FLOW_RESULTS=",
    JSON.stringify(labeled.TRADE_FLOW_RESULTS),
    "",
    "MOMENTUM_RESULTS=",
    JSON.stringify(labeled.MOMENTUM_RESULTS),
    "",
    "MEAN_REVERSION_RESULTS=",
    JSON.stringify(labeled.MEAN_REVERSION_RESULTS),
    "",
    "BREAKOUT_RESULTS=",
    JSON.stringify(labeled.BREAKOUT_RESULTS),
    "",
    "VWAP_RESULTS=",
    JSON.stringify(labeled.VWAP_RESULTS),
    "",
    "COMBINED_STRATEGY_RESULTS=",
    JSON.stringify(labeled.COMBINED_STRATEGY_RESULTS),
    "",
    "HOLDING_PERIOD_RESULTS=",
    JSON.stringify(labeled.HOLDING_PERIOD_RESULTS),
    "위 숫자는 실제로 진입하고 청산한 고정 시간 설정입니다. 1초부터 900초 가격 관찰은 매매 손익이 아니며 step16-report.json의 OBSERVATIONS에 있습니다.",
    "",
    "EXIT_RULE_RESULTS=",
    JSON.stringify(byExit),
    best ? `가장 덜 잃은 설정의 청산 이유 ${JSON.stringify(best.stresses.base.exitReasons)}` : "청산 이유가 없습니다.",
    "",
    "COST_SENSITIVITY_RESULTS=",
    JSON.stringify(labeled.COST_SENSITIVITY_RESULTS),
    "기본 수수료는 공개 USDT-M 테이커 5bp입니다. 요청한 4bp는 프로덕션 가정 스트레스입니다. 계정 수수료는 조회하지 않았습니다. 이번 실행에서 수수료 웹페이지를 다시 열지 못했습니다.",
    "",
    "MARKET_CONDITION_RESULTS=",
    `최고 거래 설정 ${best?.config.id ?? "없음"} ${JSON.stringify(labeled.MARKET_CONDITION_RESULTS)}`,
    "",
    "QUALIFIED_CANDIDATE_COUNT=",
    String(qualified.length),
    "",
    "CANDIDATE_SHORTLIST=",
    qualified.length ? qualified.map((row) => row.config.id).join(", ") : "없습니다.",
    "",
    "BEST_TRADING_CONFIGURATION=",
    best ? `${best.config.id} 통과 ${best.qualified}` : "거래 설정 결과가 없습니다.",
    "",
    "NET_ACCOUNT_PROFIT=",
    fmt(bestBase?.accountProfit),
    bestBase ? `가격 총손익 ${fmt(bestBase.rawGross)} 조정 후 총손익 ${fmt(bestBase.adjustedGross)} 체결 조정 비용 ${fmt(bestBase.modeledExecutionCost)} 수수료 ${fmt(bestBase.fees)} 펀딩 ${fmt(bestBase.funding)} 미청산 ${bestBase.incomplete} 회계 ${bestBase.accountingOk ? "맞음" : "다름"} 펀딩 반영 ${bestBase.fundingComplete ? "예" : "아니오"}` : "",
    "",
    "EXPECTED_NET_PROFIT_PER_TRADE=",
    `청산 거래만 ${fmt(bestBase?.expectedNetPerClosedTrade)}. 계좌 손익을 청산 건수로 나눈 참고값 ${fmt(bestBase?.accountProfitPerClosedTrade)}.`,
    "",
    "PROFIT_FACTOR=",
    fmt(bestBase?.profitFactor),
    "",
    "MAXIMUM_DRAWDOWN=",
    `평가 ${fmt(bestBase?.maxMarkDrawdown)} 실현 ${fmt(bestBase?.maxRealizedDrawdown)}`,
    "",
    "LONGEST_LOSING_STREAK=",
    bestBase ? String(bestBase.longestLosingStreak) : "계산할 수 없음",
    "",
    "AVERAGE_HOLDING_TIME=",
    bestBase?.averageHoldMs == null ? "계산할 수 없음" : `${fmt(bestBase.averageHoldMs)} 밀리초`,
    "",
    "PERFORMANCE_BY_DATE=",
    `최고 거래 설정 ${best?.config.id ?? "없음"} ${JSON.stringify(bestBase?.byDay ?? null)}`,
    "",
    "PERFORMANCE_BY_SYMBOL=",
    JSON.stringify(labeled.PERFORMANCE_BY_SYMBOL),
    "",
    "ORDERBOOK_CROSSCHECK_RESULT=",
    crossText,
    "",
    "EXECUTION_MODEL_LIMITATIONS=",
    labeled.EXECUTION_MODEL_LIMITATIONS,
    "",
    "STATISTICAL_SAMPLE_LIMITATIONS=",
    labeled.STATISTICAL_SAMPLE_LIMITATIONS,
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
    "TARDIS_DOWNLOAD_COUNT=",
    "0",
    "",
    "ACTUAL_RESEARCH_COMMANDS=",
    "node --no-warnings --import jiti/register scripts/step16-research.ts acquire",
    "node --no-warnings --import jiti/register scripts/step16-research.ts verify",
    "node --no-warnings --import jiti/register scripts/step16-research.ts evaluate",
    "node --no-warnings --import jiti/register scripts/step16-research.ts crosscheck",
    "node --no-warnings --import jiti/register scripts/step16-research.ts status",
    "node --no-warnings --import jiti/register scripts/step16-research.ts interrupt",
    "node --no-warnings --max-old-space-size=8192 --import jiti/register scripts/step16-research.ts all",
    "",
    "REPORT_PATHS=",
    path.join(reports, "step16-report.md"),
    path.join(reports, "step16-report.json"),
    path.join(reports, "step16-manifest.json"),
    path.join(reports, "step16-data-coverage.json"),
    path.join(reports, "step16-feature-definitions.json"),
    path.join(reports, "step16-experiment-ledger.json"),
    path.join(reports, "step16-candidate-ranking.json"),
    path.join(reports, "step16-cost-sensitivity.json"),
    path.join(reports, "step16-orderbook-crosscheck.json"),
    "",
    "REMAINING_BLOCKERS=",
    "v40n+D 원본과 독립 32세션 검증은 없습니다.",
    input.days.length < 30 ? `고정 30일 중 ${input.days.length}일만 요약했습니다.` : "고정 30일 요약을 만들었습니다.",
    input.stopped ? "중단 요청으로 남은 설정이 있을 수 있습니다." : "중단 없이 끝난 단계까지 저장했습니다.",
    "개발 성적은 검증이 아닙니다.",
    "",
    "RECOMMENDED_NEXT_EXPERIMENT=",
    qualified.length
      ? "통과로 보이는 설정도 개발 표본입니다. 검증 구간을 열지 말고, 같은 설정을 다음 개발 블록에 그대로 두십시오."
      : "이번 표본에서 기준을 다시 맞추지 마십시오. 검증과 보류는 열지 마십시오. 같은 등록 설정을 다음으로 고정한 개발 구간에 그대로 둘 때만 손실이 반복되는지 볼 수 있습니다.",
    "",
    "FINAL_STATUS=",
    input.days.length === 0
      ? "데이터를 평가하기 전에 멈췄습니다. 통과 후보를 만들 수 없습니다."
      : `개발 표본 연구를 ${input.stopped ? "일부" : "실행"}했습니다. 통과 후보 ${qualified.length}개. 수익을 보장하지 않습니다. 검증하지 않았습니다.`,
    "",
  ];
  fs.writeFileSync(path.join(reports, "step16-report.md"), `${lines.join("\n")}\n`);
}

function readSaved(root: string): SavedConfig[] {
  const dir = path.join(stepRoot(root), "configs");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as SavedConfig);
}

function readIntegrity(root: string): DayIntegrity[] {
  const dir = path.join(stepRoot(root), "bars");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith(".integrity.json")).sort().map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as DayIntegrity);
}

export async function runStep16Cli(argv: string[]): Promise<void> {
  const command = argv[0] ?? "status";
  const root = researchRoot();
  fs.mkdirSync(stepRoot(root), { recursive: true });
  if (!fs.existsSync(path.join(stepRoot(root), "initial-git.txt"))) {
    fs.writeFileSync(path.join(stepRoot(root), "initial-git.txt"), "eefc4ec main dirty-worktree-before-step16\n");
  }
  if (command === "interrupt") {
    fs.writeFileSync(stopPath(root), "stop\n");
    console.log("중단 파일을 만들었습니다. 진행 중인 설정이 끝나면 저장하고 멈춥니다.");
    return;
  }
  if (command === "status") {
    const saved = readSaved(root);
    console.log(JSON.stringify({
      configs: saved.length,
      days: readIntegrity(root).map((item) => item.day),
      stop: shouldStop(root),
      storage: dirSize(stepRoot(root)),
    }, null, 2));
    return;
  }
  process.on("SIGINT", () => {
    fs.writeFileSync(stopPath(root), "stop\n");
    console.log("중단 요청을 기록했습니다.");
  });
  assertJudgment();
  if (command === "acquire" || command === "all") await acquireStep16(root);
  let coverage: Record<string, unknown> | null = null;
  const coveragePath = path.join(stepRoot(root), "coverage-files.json");
  if (fs.existsSync(coveragePath)) coverage = JSON.parse(fs.readFileSync(coveragePath, "utf8")) as Record<string, unknown>;
  let days: string[] = [];
  let integrity = readIntegrity(root);
  if (command === "verify" || command === "evaluate" || command === "all") {
    const built = await materializeBars(root);
    days = built.days;
    integrity = built.integrity;
  } else days = integrity.map((item) => item.day);
  const funding = loadFunding(root);
  let saved = readSaved(root);
  let observations: HorizonObservation[] = [];
  if ((command === "evaluate" || command === "all") && days.length) {
    const tape = loadTape(root, days);
    const evaluated = evaluateConfigs(root, tape, funding.events);
    saved = evaluated.saved;
    observations = evaluated.observations;
  }
  if (observations.length === 0) {
    const existingReport = path.join(reportDir(root), "step16-report.json");
    if (fs.existsSync(existingReport)) {
      const existing = JSON.parse(fs.readFileSync(existingReport, "utf8")) as { OBSERVATIONS?: HorizonObservation[] };
      if (Array.isArray(existing.OBSERVATIONS)) observations = existing.OBSERVATIONS;
    }
  }
  let cross: Record<string, unknown> | null = null;
  if ((command === "crosscheck" || command === "all") && saved.length && !shouldStop(root)) {
    cross = await crossCheck(root, saved, funding.events);
  } else if (fs.existsSync(path.join(reportDir(root), "step16-orderbook-crosscheck.json"))) {
    cross = JSON.parse(fs.readFileSync(path.join(reportDir(root), "step16-orderbook-crosscheck.json"), "utf8")) as Record<string, unknown>;
  }
  if (command !== "acquire") {
    writeReports(root, {
      coverage,
      days,
      integrity,
      fundingPath: funding.path,
      fundingEvents: funding.events?.length ?? null,
      fundingChecksum: funding.checksumOk,
      saved,
      observations,
      cross,
      stopped: shouldStop(root),
    });
    console.log(path.join(reportDir(root), "step16-report.md"));
  }
}

export { assertJudgment };
